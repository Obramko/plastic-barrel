// The service worker of the web app (spec 7.6). It keeps the app shell, the page and its hashed
// assets, so the app opens on a phone with a weak connection. It never touches /api: printer states,
// visits and notifications always come from the server, and without it the app says it is offline
// instead of showing old data as live.
//
// It also shows the push messages the farm sends to this device (Web Push spec), at the end of the file.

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

/** Names the line that stands in when a closing leaves the screen empty; the next message clears it. */
const DONE_TAG = 'done';
/** How long an open window has to say it goes to the page itself. */
const ANSWER_MS = 1000;

self.addEventListener('push', (event) => {
  event.waitUntil(pushed(event.data));
});

/** A message that cannot be read still shows something: browsers end a subscription that stays silent. */
async function pushed(data) {
  let message = null;
  try {
    message = data?.json() ?? null;
  } catch {
    // Shown as the app's name below.
  }
  if (message?.type === 'close' && Array.isArray(message.tags)) await takeAway(message);
  else await show(message ?? {});
}

async function show(message) {
  const done = await self.registration.getNotifications({ tag: DONE_TAG });
  await self.registration.showNotification(message.title ?? 'Plastic Barrel', {
    body: message.body ?? '',
    tag: message.tag ?? 'notification',
    silent: message.silent === true,
    renotify: message.renotify === true && message.silent !== true,
    lang: message.lang ?? '',
    icon: '/icon-192.png',
    data: { path: message.path ?? '/notifications' },
  });
  for (const shown of done) shown.close();
}

/**
 * Takes notifications off the screen. Every push has to leave something visible, so when nothing else
 * of the app is, their line stays without a sound, marked as over.
 */
async function takeAway(message) {
  const shown = await self.registration.getNotifications();
  const over = shown.filter((each) => message.tags.includes(each.tag));
  for (const each of over) each.close();
  if (over.length < shown.length) return;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.some((each) => each.visibilityState === 'visible')) return;
  await show({ ...message, tag: DONE_TAG, silent: true });
}

self.addEventListener('notificationclick', (event) => {
  const { tag, data } = event.notification;
  event.notification.close();
  event.waitUntil(Promise.all([open(ownPath(data?.path)), dismissed(tag)]));
});

self.addEventListener('notificationclose', (event) => {
  event.waitUntil(dismissed(event.notification.tag));
});

/** Tells the farm a notification left the screen, so it sends no closing for it. */
async function dismissed(tag) {
  try {
    await fetch('/api/push/dismissed', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tags: [tag] }),
    });
  } catch {
    // Offline: the farm then sends a closing for nothing.
  }
}

/** The path when it is one of this site, else the notification list. */
function ownPath(path) {
  try {
    const url = new URL(path ?? '/notifications', self.location.origin);
    if (url.origin === self.location.origin) return url.pathname + url.search;
  } catch {
    // Not an address at all.
  }
  return '/notifications';
}

/**
 * Brings an open window of the app to the front and lets it go to the page itself, so nothing typed
 * there is lost. A window that does not answer, such as one that waits for a sign-in, loads the page.
 */
async function open(path) {
  const windows = (
    await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  ).filter((each) => !/^\/docs(\/|$)/.test(new URL(each.url).pathname));
  const app = windows.find((each) => each.visibilityState === 'visible') ?? windows[0];
  if (app === undefined) {
    await self.clients.openWindow(path);
    return;
  }
  try {
    const front = await app.focus();
    if (!(await answers(front, path))) await front.navigate(path);
  } catch {
    // The window closed meanwhile, or another build's worker controls it.
    await self.clients.openWindow(path);
  }
}

function answers(client, path) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(false), ANSWER_MS);
    port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    client.postMessage({ type: 'open', path }, [port2]);
  });
}

/** The browser changed its address at the push service: subscribes again and tells the farm. */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(subscribeAgain(event.oldSubscription, event.newSubscription));
});

async function subscribeAgain(old, given) {
  if (old == null) return;
  const now =
    given ??
    (await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: old.options.applicationServerKey,
    }));
  const { endpoint, keys } = now.toJSON();
  await fetch('/api/push/devices/current', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, ...keys, knownAs: old.endpoint }),
  });
}
