import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

// Paths as strings: under jsdom, URL objects are not the ones node:fs accepts.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path: string) => readFile(join(root, path), 'utf8');

/** The width and height a PNG file states in its header. */
async function pngSize(path: string): Promise<string> {
  const bytes = await readFile(join(root, path));
  expect(bytes.subarray(1, 4).toString('latin1'), path).toBe('PNG');
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

/** A colour token's value from the design tokens. */
async function token(name: string): Promise<string | undefined> {
  return new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(
    await read('src/styles/tokens.css'),
  )?.[1];
}

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

describe('the web app manifest', () => {
  it('makes the app installable as a standalone app', async () => {
    const manifest = JSON.parse(await read('public/manifest.webmanifest'));
    expect(manifest).toMatchObject({
      name: 'Plastic Barrel',
      short_name: 'Plastic Barrel',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    });
    const icons = manifest.icons as Icon[];
    expect(icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    for (const icon of icons) {
      expect(icon.type, icon.src).toBe('image/png');
      expect(await pngSize(`public${icon.src}`), icon.src).toBe(icon.sizes);
    }
  });

  it('takes its colours from the design tokens', async () => {
    const manifest = JSON.parse(await read('public/manifest.webmanifest'));
    expect(manifest.background_color).toBe(await token('ground'));
    expect(manifest.theme_color).toBe(await token('chrome'));
    const html = await read('index.html');
    expect(html).toContain(`<meta name="theme-color" content="${await token('chrome')}" />`);
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(await pngSize('public/apple-touch-icon.png')).toBe('180x180');
  });
});

/** A request as the worker sees it; `mode` is `navigate` for a page load. */
interface FakeRequest {
  url: string;
  method: string;
  mode: string;
}

const TYPES: Record<string, string> = {
  '': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const HTML = { headers: { 'content-type': 'text/html; charset=utf-8' } };

/** What the server sends for a path: a file with its media type, or the app page for the rest. */
function serverAnswer(pathname: string): Response {
  const extension = /\.[a-z]+$/.exec(pathname)?.[0] ?? '';
  return new Response(`fresh ${pathname}`, {
    headers: { 'content-type': TYPES[extension] ?? 'text/plain' },
  });
}

/** A notification on the device's screen. */
interface Shown {
  title: string;
  body: string;
  tag: string;
  silent: boolean;
  renotify: boolean;
  data: { path: string };
  close: () => void;
}

/** An open window as the worker sees it; `answers` says whether the app in it hears the worker. */
class FakeWindow {
  readonly went: string[] = [];
  readonly url: string;
  readonly visibilityState: 'visible' | 'hidden';
  readonly answers: boolean;
  focused = false;
  constructor(url: string, visibilityState: 'visible' | 'hidden' = 'hidden', answers = true) {
    this.url = url;
    this.visibilityState = visibilityState;
    this.answers = answers;
  }
  async focus() {
    this.focused = true;
    return this;
  }
  postMessage(message: { path: string }, ports: MessagePort[]) {
    if (!this.answers) return;
    this.went.push(`router ${message.path}`);
    ports[0]?.postMessage('ok');
    ports[0]?.close();
  }
  async navigate(path: string) {
    this.went.push(`load ${path}`);
  }
}

/** Runs `public/sw.js` against fake browser parts: one origin, a cache store and a network. */
class Worker {
  readonly listeners = new Map<string, (event: unknown) => void>();
  readonly store = new Map<string, Map<string, Response>>();
  readonly fetched: string[] = [];
  /** Answers by path that differ from the server's usual ones. */
  readonly answers = new Map<string, () => Response>();
  online = true;
  /** What is on the device's screen. */
  screen: Shown[] = [];
  windows: FakeWindow[] = [];
  readonly opened: string[] = [];
  /** What the worker told the farm: the method, the path and the body. */
  readonly told: Array<[string, string, unknown]> = [];

  async start(): Promise<void> {
    const caches = {
      open: async (name: string) => {
        const entries = this.store.get(name) ?? new Map<string, Response>();
        this.store.set(name, entries);
        const key = (request: string | FakeRequest) =>
          new URL(typeof request === 'string' ? request : request.url, 'https://farm.cats')
            .pathname;
        return {
          match: async (request: string | FakeRequest) => entries.get(key(request))?.clone(),
          put: async (request: string | FakeRequest, response: Response) => {
            entries.delete(key(request));
            entries.set(key(request), response);
          },
          // Like the browser's: fetches every path and keeps nothing unless all of them succeed.
          addAll: async (paths: string[]) => {
            const responses = await Promise.all(paths.map((path) => network(path)));
            if (responses.some((response) => !response.ok)) throw new TypeError('Request failed');
            paths.forEach((path, i) => {
              const response = responses[i];
              if (response !== undefined) entries.set(key(path), response);
            });
          },
          // Like the browser's: keeps nothing and fails when the answer is not OK.
          add: async (path: string) => {
            const response = await network(path);
            if (!response.ok) throw new TypeError('Request failed');
            entries.set(key(path), response);
          },
          keys: async () =>
            [...entries.keys()].map((path) => ({ url: `https://farm.cats${path}` })),
          delete: async (request: string | FakeRequest) => entries.delete(key(request)),
        };
      },
      keys: async () => [...this.store.keys()],
      delete: async (name: string) => this.store.delete(name),
    };
    const network = async (request: string | FakeRequest, init?: RequestInit) => {
      if (init?.method !== undefined) {
        this.told.push([init.method, String(request), JSON.parse(String(init.body))]);
        if (!this.online) throw new TypeError('Failed to fetch');
        return new Response(null, { status: 204 });
      }
      const url = typeof request === 'string' ? request : request.url;
      this.fetched.push(url);
      if (!this.online) throw new TypeError('Failed to fetch');
      const pathname = new URL(url, 'https://farm.cats').pathname;
      return this.answers.get(pathname)?.() ?? serverAnswer(pathname);
    };
    const self = {
      location: new URL('https://farm.cats/'),
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        this.listeners.set(type, listener),
      skipWaiting: async () => {},
      clients: {
        claim: async () => {},
        matchAll: async () => this.windows,
        openWindow: async (path: string) => void this.opened.push(path),
      },
      registration: {
        getNotifications: async ({ tag }: { tag?: string } = {}) =>
          this.screen.filter((shown) => tag === undefined || shown.tag === tag),
        showNotification: async (title: string, options: Omit<Shown, 'title' | 'close'>) => {
          const shown: Shown = {
            ...options,
            title,
            close: () => {
              this.screen = this.screen.filter((each) => each !== shown);
            },
          };
          this.screen = [...this.screen.filter((each) => each.tag !== shown.tag), shown];
        },
        pushManager: {
          subscribe: async () => ({
            toJSON: () => ({
              endpoint: 'https://fcm.googleapis.com/fcm/send/new',
              keys: { p256dh: 'p', auth: 'a' },
            }),
          }),
        },
      },
    };
    runInNewContext(await read('public/sw.js'), {
      self,
      caches,
      fetch: network,
      URL,
      Response,
      Promise,
      MessageChannel,
      setTimeout,
      clearTimeout,
    });
    let installed: Promise<unknown> = Promise.resolve();
    this.listeners.get('install')?.({ waitUntil: (work: Promise<unknown>) => (installed = work) });
    await installed;
  }

  /** An event the worker waits with; resolves when it is done. */
  async happens(type: string, event: object): Promise<void> {
    let work: Promise<unknown> = Promise.resolve();
    this.listeners.get(type)?.({
      ...event,
      waitUntil: (promise: Promise<unknown>) => {
        work = promise;
      },
    });
    await work;
  }

  push(message: object): Promise<void> {
    return this.happens('push', { data: { json: () => message } });
  }

  /** The person taps the notification with this tag. */
  tap(tag: string): Promise<void> {
    const notification = this.screen.find((shown) => shown.tag === tag);
    return this.happens('notificationclick', { notification });
  }

  /** A message from the page, such as the assets it loaded; resolves when the worker is done. */
  async message(data: unknown): Promise<void> {
    let work: Promise<unknown> = Promise.resolve();
    this.listeners.get('message')?.({
      data,
      waitUntil: (promise: Promise<unknown>) => {
        work = promise;
      },
    });
    await work;
  }

  /** What the worker answers, or null when it leaves the request to the browser. */
  async fetch(url: string, init: { method?: string; mode?: string } = {}): Promise<string | null> {
    let answer: Promise<Response> | null = null;
    this.listeners.get('fetch')?.({
      request: { url, method: init.method ?? 'GET', mode: init.mode ?? 'cors' },
      respondWith: (response: Promise<Response>) => {
        answer = response;
      },
    });
    if (answer === null) return null;
    return (await (answer as Promise<Response>)).text();
  }

  cached(): string[] {
    return [...this.store.values()].flatMap((entries) => [...entries.keys()]);
  }
}

describe('the service worker', () => {
  let worker: Worker;

  beforeEach(async () => {
    worker = new Worker();
    await worker.start();
  });

  it('keeps the app shell when it installs', () => {
    expect(worker.cached()).toEqual(expect.arrayContaining(['/', '/manifest.webmanifest']));
  });

  it('keeps what the page loads when it installs, so the app opens offline after one visit', async () => {
    const fresh = new Worker();
    fresh.answers.set(
      '/',
      () =>
        new Response(
          '<!doctype html><title>plastic-barrel</title>' +
            '<script type="module" crossorigin src="/assets/index-mittens.js"></script>' +
            '<link rel="modulepreload" crossorigin href="/assets/vendor-socks.js">' +
            '<link rel="stylesheet" crossorigin href="/assets/index-luna.css">',
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        ),
    );
    fresh.answers.set(
      '/assets/index-luna.css',
      () =>
        new Response(
          '@font-face{src:url(/assets/geist-latin-400-tiger.woff2) format("woff2"),' +
            'url(/assets/geist-latin-400-tiger.woff) format("woff")}',
          { headers: { 'content-type': 'text/css' } },
        ),
    );
    await fresh.start();
    fresh.online = false;
    for (const path of [
      '/assets/index-mittens.js',
      '/assets/vendor-socks.js',
      '/assets/geist-latin-400-tiger.woff2',
    ]) {
      expect(await fresh.fetch(`https://farm.cats${path}`), path).toBe(`fresh ${path}`);
    }
    expect(await fresh.fetch('https://farm.cats/assets/index-luna.css')).toContain('@font-face');
    // Every browser that runs the app reads woff2, so the older font files are left out.
    expect(fresh.cached()).not.toContain('/assets/geist-latin-400-tiger.woff');
  });

  it('never answers or stores API requests', async () => {
    for (const url of [
      'https://farm.cats/api/printers',
      'https://farm.cats/api',
      'https://farm.cats/api/auth/me',
    ]) {
      expect(await worker.fetch(url), url).toBeNull();
    }
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/api/visit', { mode: 'navigate' })).toBeNull();
    expect(worker.cached().some((path) => path.startsWith('/api'))).toBe(false);
  });

  it('leaves percent-encoded API paths alone, as the server decodes them', async () => {
    worker.answers.set('/%61pi/auth/me', () => Response.json({ username: 'mittens' }));
    expect(await worker.fetch('https://farm.cats/%61pi/auth/me', { mode: 'navigate' })).toBeNull();
    expect(await worker.fetch('https://farm.cats/%61pi/printers')).toBeNull();
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/notifications', { mode: 'navigate' })).toBe(
      'fresh /',
    );
  });

  it('leaves the docs site to the browser, so a help page never becomes the app', async () => {
    for (const url of [
      'https://farm.cats/docs',
      'https://farm.cats/docs/',
      'https://farm.cats/docs/uk/daily-work/clear-plates',
    ]) {
      expect(await worker.fetch(url, { mode: 'navigate' }), url).toBeNull();
    }
    expect(await worker.fetch('https://farm.cats/docs/assets/app.Whiskers1.js')).toBeNull();
    expect(worker.cached().some((path) => path.startsWith('/docs'))).toBe(false);
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/notifications', { mode: 'navigate' })).toBe(
      'fresh /',
    );
  });

  it('keeps only an HTML page as the shell', async () => {
    worker.answers.set('/printers/1', () => Response.json({ error: 'Not found' }));
    expect(await worker.fetch('https://farm.cats/printers/1', { mode: 'navigate' })).toBe(
      '{"error":"Not found"}',
    );
    expect(await worker.fetch('https://farm.cats/manifest.webmanifest', { mode: 'navigate' })).toBe(
      'fresh /manifest.webmanifest',
    );
    worker.answers.set('/printers/2', () => new Response('Bad gateway', { status: 502 }));
    await worker.fetch('https://farm.cats/printers/2', { mode: 'navigate' });
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/notifications', { mode: 'navigate' })).toBe(
      'fresh /',
    );
  });

  it('leaves other methods and other sites alone', async () => {
    expect(await worker.fetch('https://farm.cats/assets/app.js', { method: 'POST' })).toBeNull();
    expect(await worker.fetch('https://cat-toys.example/feather.js')).toBeNull();
  });

  it('loads pages from the network and falls back to the kept shell offline', async () => {
    expect(await worker.fetch('https://farm.cats/printers/1', { mode: 'navigate' })).toBe(
      'fresh /printers/1',
    );
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/notifications', { mode: 'navigate' })).toBe(
      'fresh /printers/1',
    );
  });

  it('hands out the new build after a deploy, never the page it kept', async () => {
    worker.answers.set('/', () => new Response('<script src="/assets/index-old.js">', HTML));
    expect(await worker.fetch('https://farm.cats/', { mode: 'navigate' })).toContain('index-old');
    // The deploy: the server now sends the page of the new build, whose assets have new names.
    worker.answers.set('/', () => new Response('<script src="/assets/index-new.js">', HTML));
    expect(await worker.fetch('https://farm.cats/', { mode: 'navigate' })).toContain('index-new');
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/printers', { mode: 'navigate' })).toContain(
      'index-new',
    );
  });

  it('passes on that an asset of an old build is gone, so the page can reload', async () => {
    worker.answers.set('/assets/FarmPage-old.js', () => new Response('', { status: 404 }));
    expect(await worker.fetch('https://farm.cats/assets/FarmPage-old.js')).toBe('');
    expect(worker.cached()).not.toContain('/assets/FarmPage-old.js');
  });

  it('keeps hashed assets once fetched and serves them from the cache', async () => {
    expect(await worker.fetch('https://farm.cats/assets/index-mittens.js')).toBe(
      'fresh /assets/index-mittens.js',
    );
    worker.online = false;
    expect(await worker.fetch('https://farm.cats/assets/index-mittens.js')).toBe(
      'fresh /assets/index-mittens.js',
    );
  });

  it('keeps the assets the page says it loaded, so the app opens offline after one visit', async () => {
    await worker.message({
      type: 'keep',
      paths: ['/assets/FarmPage-mittens.js', '/assets/uk-socks.js'],
    });
    worker.online = false;
    for (const path of ['/assets/FarmPage-mittens.js', '/assets/uk-socks.js']) {
      expect(await worker.fetch(`https://farm.cats${path}`), path).toBe(`fresh ${path}`);
    }
  });

  it("keeps only the app's own hashed assets", async () => {
    const fetched = worker.fetched.length;
    const cached = worker.cached();
    await worker.message({
      type: 'keep',
      paths: [
        '/api/printers',
        '/sw.js',
        '/assets/../manifest.webmanifest',
        'https://cat-toys.example/assets/x.js',
        42,
      ],
    });
    await worker.message({ type: 'feed', paths: ['/assets/FarmPage-mittens.js'] });
    await worker.message({ type: 'keep', paths: '/assets/FarmPage-mittens.js' });
    expect(worker.fetched.length).toBe(fetched);
    expect(worker.cached()).toEqual(cached);
  });

  it('skips an asset that cannot be fetched and keeps the rest', async () => {
    worker.answers.set('/assets/gone-tiger.js', () => new Response('Gone', { status: 404 }));
    await worker.message({
      type: 'keep',
      paths: ['/assets/gone-tiger.js', '/assets/PrinterPage-luna.js'],
    });
    expect(worker.cached()).toContain('/assets/PrinterPage-luna.js');
    expect(worker.cached()).not.toContain('/assets/gone-tiger.js');
  });

  it('does not fetch again an asset it already keeps', async () => {
    await worker.fetch('https://farm.cats/assets/FarmPage-mittens.js');
    const fetched = worker.fetched.length;
    await worker.message({ type: 'keep', paths: ['/assets/FarmPage-mittens.js'] });
    expect(worker.fetched.length).toBe(fetched);
  });

  it('keeps a bounded number of assets', async () => {
    for (let i = 0; i < 250; i++) await worker.fetch(`https://farm.cats/assets/chunk-${i}.js`);
    const assets = worker.cached().filter((path) => path.startsWith('/assets/'));
    expect(assets).toHaveLength(200);
    expect(assets).toContain('/assets/chunk-249.js');
  });
});

describe('push messages in the service worker (Web Push spec)', () => {
  const PAUSED = {
    type: 'show',
    tag: 'n-mittens',
    title: 'Mittens',
    body: 'Print paused: filament ran out',
    path: '/printers/mittens',
    silent: false,
    renotify: false,
    lang: 'en',
  };
  const RESUMED = {
    type: 'close',
    tags: ['n-mittens'],
    title: 'Mittens',
    body: 'Print paused: filament ran out ✓ print resumed',
    lang: 'en',
  };
  let worker: Worker;
  const tags = () => worker.screen.map((shown) => shown.tag);

  beforeEach(async () => {
    worker = new Worker();
    await worker.start();
  });

  it('shows a notification with what the farm says of it', async () => {
    await worker.push(PAUSED);
    expect(worker.screen).toMatchObject([
      {
        title: 'Mittens',
        body: 'Print paused: filament ran out',
        tag: 'n-mittens',
        silent: false,
        data: { path: '/printers/mittens' },
      },
    ]);
  });

  it('shows something for a message it cannot read, as browsers ask', async () => {
    await worker.happens('push', { data: null });
    await worker.happens('push', {
      data: {
        json: () => {
          throw new SyntaxError('no JSON');
        },
      },
    });
    expect(worker.screen).toMatchObject([
      { title: 'Plastic Barrel', data: { path: '/notifications' } },
    ]);
  });

  it('takes a closed notification away while another one stays', async () => {
    await worker.push(PAUSED);
    await worker.push({ ...PAUSED, tag: 'n-luna', title: 'Luna' });
    await worker.push(RESUMED);
    expect(tags()).toEqual(['n-luna']);
  });

  it('leaves a quiet line when the screen would be empty, until the next message', async () => {
    await worker.push(PAUSED);
    await worker.push(RESUMED);
    expect(worker.screen).toMatchObject([
      { tag: 'done', silent: true, renotify: false, body: RESUMED.body },
    ]);
    await worker.push({ ...PAUSED, tag: 'n-luna' });
    expect(tags()).toEqual(['n-luna']);
  });

  it('leaves no line while the person looks at the app', async () => {
    worker.windows = [new FakeWindow('https://farm.cats/', 'visible')];
    await worker.push(PAUSED);
    await worker.push(RESUMED);
    expect(tags()).toEqual([]);
  });

  it('opens the page in the open window through the app, and tells the farm', async () => {
    const docs = new FakeWindow('https://farm.cats/docs/en/', 'visible');
    const app = new FakeWindow('https://farm.cats/queue');
    worker.windows = [docs, app];
    await worker.push(PAUSED);
    await worker.tap('n-mittens');
    expect(app.focused).toBe(true);
    expect(app.went).toEqual(['router /printers/mittens']);
    expect(docs.went).toEqual([]);
    expect(worker.opened).toEqual([]);
    expect(tags()).toEqual([]);
    expect(worker.told).toEqual([['POST', '/api/push/dismissed', { tags: ['n-mittens'] }]]);
  });

  it('loads the page in a window that does not answer', async () => {
    const app = new FakeWindow('https://farm.cats/', 'visible', false);
    worker.windows = [app];
    await worker.push(PAUSED);
    await worker.tap('n-mittens');
    expect(app.went).toEqual(['load /printers/mittens']);
  });

  it('opens a window when there is none, and never one of another site', async () => {
    worker.online = false;
    await worker.push(PAUSED);
    await worker.tap('n-mittens');
    await worker.push({ ...PAUSED, path: '//cat-toys.example/feather' });
    await worker.tap('n-mittens');
    expect(worker.opened).toEqual(['/printers/mittens', '/notifications']);
  });

  it('tells the farm what the person swiped away', async () => {
    await worker.happens('notificationclose', { notification: { tag: 'n-mittens' } });
    expect(worker.told).toEqual([['POST', '/api/push/dismissed', { tags: ['n-mittens'] }]]);
  });

  it('tells the farm the new address when the browser changed it', async () => {
    await worker.happens('pushsubscriptionchange', {
      oldSubscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/old',
        options: { applicationServerKey: new ArrayBuffer(65) },
      },
      newSubscription: null,
    });
    expect(worker.told).toEqual([
      [
        'PUT',
        '/api/push/devices/current',
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/new',
          p256dh: 'p',
          auth: 'a',
          knownAs: 'https://fcm.googleapis.com/fcm/send/old',
        },
      ],
    ]);
  });
});
