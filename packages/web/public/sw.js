// The service worker of the web app (spec 7.6). It keeps the app shell, the page and its hashed
// assets, so the app opens on a phone with a weak connection. It never touches /api: printer states,
// visits and notifications always come from the server, and without it the app says it is offline
// instead of showing old data as live.

const SHELL = 'pb-shell-v1';
/**
 * Files kept at install, with the assets the page names. Every other asset (a page loaded on
 * demand) is kept when the app loads it through this worker, or when the app tells the worker it
 * loaded it before the worker took control.
 */
const SHELL_FILES = ['/', '/manifest.webmanifest', '/favicon.svg', '/icon-192.png'];
/** Hashed assets kept at most; the oldest go first, so old builds do not pile up. */
const ASSET_LIMIT = 200;

self.addEventListener('install', (event) => {
  event.waitUntil(keepShell().then(() => self.skipWaiting()));
});

/**
 * Keeps the shell files, then the scripts and styles the page names and the fonts its styles name.
 * The first visit loaded them before this worker ran, so without this the app could not start
 * offline. Only woff2 fonts are kept: every browser that runs the app reads them.
 */
async function keepShell() {
  const cache = await caches.open(SHELL);
  await cache.addAll(SHELL_FILES);
  const page = await cache.match('/');
  const assets = page === undefined ? [] : assetsIn(await page.text(), /(?:src|href)="([^"]+)"/g);
  await cache.addAll(assets);
  const fonts = [];
  for (const style of assets.filter((path) => path.endsWith('.css'))) {
    const kept = await cache.match(style);
    if (kept === undefined) continue;
    fonts.push(...assetsIn(await kept.text(), /url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/g));
  }
  await cache.addAll([...new Set(fonts)]);
}

/** The distinct hashed asset paths that `pattern` (one capture group) finds in `text`. */
function assetsIn(text, pattern) {
  const paths = [...text.matchAll(pattern)].map((match) => match[1]);
  return [...new Set(paths.filter((path) => path.startsWith('/assets/')))];
}

/**
 * The page names the assets it loaded, such as the farm page's chunks, which on a first visit load
 * before this worker is active. Each is kept like an asset fetched through the worker, so the app
 * opens offline after that one visit.
 */
self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type !== 'keep' || !Array.isArray(data.paths)) return;
  event.waitUntil(keepAssets(data.paths));
});

/** Keeps the app's own hashed assets among `paths`, one at a time; one that fails is skipped. */
async function keepAssets(paths) {
  const cache = await caches.open(SHELL);
  for (const path of paths.filter(isAssetPath)) {
    if ((await cache.match(path)) !== undefined) continue;
    try {
      await cache.add(path);
    } catch {
      // Gone or offline: the next visit loads it again.
    }
  }
  await prune(cache);
}

function isAssetPath(path) {
  return typeof path === 'string' && path.startsWith('/assets/') && !path.includes('..');
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name !== SHELL).map((name) => caches.delete(name))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isApiPath(url.pathname)) return;
  // The docs site is pages of its own, not the app: none of them may become the kept shell.
  if (url.pathname === '/docs' || url.pathname.startsWith('/docs/')) return;
  if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(request));
  else if (SHELL_FILES.includes(url.pathname))
    event.respondWith(networkFirst(request, url.pathname, (response) => response.ok));
});

/**
 * Whether the server routes a path to the API. The server decodes percent-escapes first, so
 * `/%61pi/...` is an API path too; a path that does not decode is left to the browser as well.
 */
function isApiPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  return decoded === '/api' || decoded.startsWith('/api/');
}

/**
 * Any page of the app is index.html; the newest one wins, the kept one serves when offline. Only an
 * HTML page replaces the kept one, so a navigation to a file or an error never becomes the shell.
 */
function page(request) {
  return networkFirst(
    request,
    '/',
    (response) =>
      response.ok && (response.headers.get('content-type') ?? '').startsWith('text/html'),
  );
}

async function networkFirst(request, key, keep) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (keep(response)) await cache.put(key, response.clone());
    return response;
  } catch (error) {
    const kept = await cache.match(key);
    if (kept !== undefined) return kept;
    throw error;
  }
}

/** Hashed assets never change, so a kept one is always right. */
async function asset(request) {
  const cache = await caches.open(SHELL);
  const kept = await cache.match(request);
  if (kept !== undefined) return kept;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    await prune(cache);
  }
  return response;
}

async function prune(cache) {
  const assets = (await cache.keys()).filter((entry) =>
    new URL(entry.url).pathname.startsWith('/assets/'),
  );
  for (const entry of assets.slice(0, Math.max(0, assets.length - ASSET_LIMIT)))
    await cache.delete(entry);
}
