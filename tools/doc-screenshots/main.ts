/**
 * Takes the user documentation screenshots: `pnpm docs:screenshots [--only <shot>]...`.
 *
 * It builds the web app, starts the docs farm (farm.ts) and Chromium in the official Playwright
 * image, and takes every shot in shots.ts in English and Ukrainian. A file is written only when the
 * picture changed, so a run on unchanged code writes nothing. Needs Docker and `pnpm db:up`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { type Browser, chromium } from 'playwright-core';
import { userDocsRoot } from '../user-docs/check.ts';
import { compressed, differs } from './compare.ts';
import { type DocsFarm, PRINTER_NAMES, startDocsFarm, webDistDir } from './farm.ts';
import { type Shot, selectShots, sharesFarm } from './shots.ts';

const LANGUAGES = ['en', 'uk'] as const;
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  tablet: { width: 1280, height: 800 },
} as const;
/**
 * A cropped shot on a phone gets a tall screen, so the bar fixed to the bottom of the screen does
 * not cover the element.
 */
const PHONE_CROP_HEIGHT = 1600;
/** How long the browser container may take to answer, the first `npx` download included. */
const BROWSER_START_MS = 180_000;

const { values } = parseArgs({
  options: {
    only: { type: 'string', multiple: true, default: [] },
    'skip-build': { type: 'boolean', default: false },
  },
});
const selected = selectShots(values.only);

const playwrightVersion: string = createRequire(import.meta.url)(
  'playwright-core/package.json',
).version;
const image = `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;
const repositoryRoot = join(import.meta.dirname, '..', '..');
// On Linux the container shares the host's network and reaches the server on the loopback; Docker
// Desktop has no such network, so the server listens on every address and the browser goes through
// host.docker.internal.
const hostNetwork = process.platform === 'linux';

const cleanups: (() => Promise<void> | void)[] = [];
let stopping = false;
async function cleanUp(): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      console.error(error);
    }
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void cleanUp().then(() => process.exit(130));
  });
}

try {
  if (!values['skip-build']) {
    console.log('Building the web app…');
    execFileSync('pnpm', ['build:web'], {
      cwd: repositoryRoot,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
  if (!existsSync(join(webDistDir, 'index.html'))) {
    throw new Error(`No web app in ${webDistDir}; run pnpm build:web`);
  }

  console.log('Starting the browser and the farm…');
  const browserPort = await freePort();
  const container = startBrowserContainer(browserPort);
  cleanups.push(() => {
    execFileSync('docker', ['rm', '--force', container], { stdio: 'ignore' });
  });
  const startFarm = () =>
    startDocsFarm({ host: hostNetwork ? '127.0.0.1' : '0.0.0.0', webDist: webDistDir });
  const browser = await connectBrowser(browserPort);
  cleanups.push(() => browser.close());

  // The shots that change nothing share one farm; each of the others gets a farm of its own.
  let shared: DocsFarm | null = null;
  const written: string[] = [];
  for (const shot of selected) {
    let farm: DocsFarm;
    let own: DocsFarm | null = null;
    if (sharesFarm(shot)) {
      if (shared === null) {
        shared = await startFarm();
        const started = shared;
        cleanups.push(() => started.stop());
      }
      farm = shared;
    } else {
      own = await startFarm();
      farm = own;
    }
    try {
      await shot.setUp?.(farm);
      for (const language of LANGUAGES) {
        const file = join(userDocsRoot, 'screenshots', language, `${shot.name}.png`);
        const picture = compressed(await take(browser, farm, shot, language));
        const onDisk = existsSync(file) ? readFileSync(file) : null;
        if (differs(onDisk, picture)) {
          mkdirSync(join(file, '..'), { recursive: true });
          writeFileSync(file, picture);
          written.push(relative(repositoryRoot, file));
        }
      }
    } catch (error) {
      throw new Error(`Shot ${shot.name}: ${error instanceof Error ? error.message : error}`);
    } finally {
      await own?.stop();
    }
  }
  console.log(written.length === 0 ? 'Nothing changed.' : `Wrote:\n  ${written.join('\n  ')}`);
} catch (error) {
  process.exitCode = 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  await cleanUp();
}

async function take(
  browser: Browser,
  farm: DocsFarm,
  shot: Shot,
  language: (typeof LANGUAGES)[number],
): Promise<Uint8Array> {
  await farm.setLanguage(language);
  const baseUrl = browserUrl(farm.baseUrl);
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport:
      shot.viewport === 'phone' && shot.crop !== undefined
        ? { ...VIEWPORTS.phone, height: PHONE_CROP_HEIGHT }
        : { ...VIEWPORTS[shot.viewport], height: shot.height ?? VIEWPORTS[shot.viewport].height },
    deviceScaleFactor: 1,
    // The app has one theme, dark (docs/design/style-guide.md).
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    timezoneId: 'UTC',
    locale: language === 'uk' ? 'uk-UA' : 'en-GB',
  });
  try {
    await context.clock.setFixedTime(farm.now());
    // The language comes as it does for a person: the choice the app remembers.
    await context.addInitScript((locale) => localStorage.setItem('pb.locale', locale), language);
    if (shot.signedOut !== true) {
      const value = farm.sessions[shot.as ?? 'admin'];
      await context.addCookies([{ name: 'pb_session', value, url: baseUrl }]);
    }
    const page = await context.newPage();
    await page.goto(routeOf(shot, farm), { waitUntil: 'networkidle' });
    // A string, since the tools compile without the DOM's types.
    await page.evaluate('document.fonts.ready.then(() => true)');
    await shot.prepare?.(farm, page);
    await page.waitForLoadState('networkidle');
    const options = { animations: 'disabled', caret: 'hide' } as const;
    return shot.crop === undefined
      ? await page.screenshot(options)
      : await page.locator(shot.crop).screenshot(options);
  } finally {
    await context.close();
  }
}

function routeOf(shot: Shot, farm: DocsFarm): string {
  let route = shot.route;
  for (const name of PRINTER_NAMES) route = route.replaceAll(`{${name}}`, farm.printerIds[name]);
  for (const [name, id] of Object.entries(farm.catalog.plates)) {
    route = route.replaceAll(`{plate:${name}}`, id);
  }
  return route;
}

/** The server's address as the browser in its container reaches it. */
function browserUrl(baseUrl: string): string {
  return hostNetwork ? baseUrl : baseUrl.replace('127.0.0.1', 'host.docker.internal');
}

function startBrowserContainer(port: number): string {
  const network = hostNetwork
    ? ['--network', 'host']
    : ['--publish', `127.0.0.1:${port}:${port}`, '--add-host', 'host.docker.internal:host-gateway'];
  const listen = hostNetwork ? '127.0.0.1' : '0.0.0.0';
  return execFileSync(
    'docker',
    [
      'run',
      '--detach',
      '--rm',
      '--init',
      ...network,
      '--user',
      'pwuser',
      '--workdir',
      '/home/pwuser',
      image,
      '/bin/sh',
      '-c',
      `npx -y playwright@${playwrightVersion} run-server --port ${port} --host ${listen}`,
    ],
    { encoding: 'utf8' },
  ).trim();
}

async function connectBrowser(port: number): Promise<Browser> {
  const deadline = performance.now() + BROWSER_START_MS;
  for (;;) {
    try {
      return await chromium.connect(`ws://127.0.0.1:${port}/`, { timeout: 5_000 });
    } catch (error) {
      if (performance.now() > deadline) {
        throw new Error(`The browser in ${image} did not answer on port ${port}: ${error}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (typeof address === 'object' && address !== null) resolve(address.port);
        else reject(new Error('No free port'));
      });
    });
  });
}
