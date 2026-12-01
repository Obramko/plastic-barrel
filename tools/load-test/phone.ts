/**
 * The farm page on a phone: Chromium from the official Playwright image at 390 × 844 with its CPU
 * slowed down, signed in with a session cookie. It measures how long the page takes until every
 * printer tile is on screen, what it downloads, what the event stream sends in a minute, and how
 * long the slowest tap takes to paint (the browser's Event Timing, the measure behind Interaction to
 * Next Paint).
 */
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { type Browser, chromium } from 'playwright-core';

export interface PhoneResult {
  cpuSlowdown: number;
  /** From the start of the navigation until the head counts the printers. */
  pageShownMs: number;
  /** From the tap that opens the place with every printer until all their tiles are there. */
  tilesShownMs: number;
  tiles: number;
  /** How tall the farm page is once its tiles are open, in CSS pixels. */
  pageHeightPx: number;
  /** What the first load downloaded, compressed as sent. */
  loadBytes: number;
  /** What the event stream sent in the minute the page stayed open. */
  streamBytesPerMinute: number;
  streamMessagesPerMinute: number;
  /** The longest main-thread tasks while the page stayed open, summed. */
  longTasksMsPerMinute: number;
  /** The slowest tap or key press, from input to the next paint. */
  slowestInteractionMs: number;
  /**
   * From the script's tap on a tile until the printer page's frame with the printer's name in its
   * heading. A tap can paint early and the page come later; this is the wait a person sees, with
   * `tapReachedPageMs` of the automation's own before it.
   */
  printerPageAfterTapMs: number;
  /**
   * The part of `printerPageAfterTapMs` before the touch reaches the page: the browser automation
   * scrolls the tile into view and waits for it to stand still first, which a finger does not.
   */
  tapReachedPageMs: number;
  /** From the same tap until the frame that also draws the page's tabs, the rest of the page. */
  printerPageFullAfterTapMs: number;
  interactions: Array<{ name: string; ms: number; atMs: number }>;
  /**
   * The long animation frames of each tap that took 150 ms or more: how long
   * each took, how much of it was script and how much style and layout, and its longest scripts
   * (what started them, the function and the file). It shows what a slow tap spent its time on.
   */
  tapFrames: TapFrame[];
  /** The long animation frames from the touch on the tile until the printer page's first frame. */
  printerPageFrames: TapFrame[];
}

export interface TapFrame {
  atMs: number;
  durationMs: number;
  /** From the frame's start to its rendering: scripts, mostly. */
  scriptMs: number;
  /** Style and layout of the rendering at the end of the frame. */
  layoutMs: number;
  scripts: Array<{ invoker: string; fn: string; source: string; ms: number }>;
}

const VERSION: string = createRequire(import.meta.url)('playwright-core/package.json').version;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address !== null ? resolve(address.port) : reject(),
      );
    });
  });
}

/** Starts Chromium in the Playwright image on the host network; returns it and the way to stop. */
async function startBrowser(name: string): Promise<{ browser: Browser; stop: () => void }> {
  const port = await freePort();
  const image = `mcr.microsoft.com/playwright:v${VERSION}-noble`;
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      name,
      '--network',
      'host',
      '--cpus',
      '2',
      '--init',
      image,
      '/bin/sh',
      '-c',
      `npx -y playwright@${VERSION} run-server --port ${port} --host 127.0.0.1`,
    ],
    { stdio: 'ignore' },
  );
  const stop = () => {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    } catch {}
    child.kill();
  };
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const browser = await chromium.connect(`ws://127.0.0.1:${port}/`, { timeout: 5_000 });
      return { browser, stop };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  stop();
  throw new Error('The browser container did not start');
}

export async function measurePhone(options: {
  baseUrl: string;
  sessionCookie: string;
  expectedTiles: number;
  /**
   * Filters in the farm page's address, such as `state=idle`; the tiles to wait for are then the
   * "N of M" its places heading shows. Empty for the whole farm.
   */
  search?: string;
  /** The name of the printer whose tile the minute taps, so runs open the same page; the first tile without it. */
  tap?: string;
  cpuSlowdown: number;
  containerName: string;
  /** Where a screenshot of the page goes when the measuring fails. */
  failureShot: string;
  /**
   * Where the CPU profile of the tap that opens the printer page goes (a `.cpuprofile` for the
   * browser's DevTools), from the tap until the page is drawn; none when absent.
   */
  tapProfile?: string;
}): Promise<PhoneResult> {
  const { browser, stop } = await startBrowser(options.containerName);
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      // The page's own CSP forbids the strings this script evaluates in it; it costs no speed.
      bypassCSP: true,
    });
    const url = new URL(options.baseUrl);
    await context.addCookies([
      { name: 'pb_session', value: options.sessionCookie, domain: url.hostname, path: '/' },
    ]);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpuSlowdown });
    await cdp.send('Network.enable');
    let loadBytes = 0;
    let streamBytes = 0;
    let streamMessages = 0;
    let counting = false;
    cdp.on('Network.loadingFinished', (event) => {
      if (!counting) loadBytes += event.encodedDataLength;
    });
    cdp.on('Network.webSocketFrameReceived', (event) => {
      if (!counting) return;
      streamBytes += event.response.payloadData.length;
      streamMessages += 1;
    });
    // Browser code goes in as text: this file is typed for Node, not for the page.
    await page.addInitScript({
      content: `
        window.__longTasks = 0;
        window.__events = [];
        window.__touchedAt = null;
        addEventListener('pointerdown', (event) => { window.__touchedAt = event.timeStamp; }, true);
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__longTasks += entry.duration;
        }).observe({ type: 'longtask', buffered: true });
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__events.push([entry.name, entry.duration, entry.startTime]);
        }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
        window.__frames = [];
        new PerformanceObserver((list) => {
          for (const f of list.getEntries()) {
            const end = f.startTime + f.duration;
            window.__frames.push({
              atMs: Math.round(f.startTime),
              durationMs: Math.round(f.duration),
              scriptMs: Math.round((f.renderStart || end) - f.startTime),
              layoutMs: f.styleAndLayoutStart ? Math.round(end - f.styleAndLayoutStart) : 0,
              scripts: [...f.scripts]
                .sort((a, b) => b.duration - a.duration)
                .slice(0, 5)
                .map((s) => ({
                  invoker: s.invoker,
                  fn: s.sourceFunctionName,
                  source: (s.sourceURL || '').split('/').pop() + ':' + s.sourceCharPosition,
                  ms: Math.round(s.duration),
                })),
            });
          }
        }).observe({ type: 'long-animation-frame', buffered: true });
      `,
    });
    // The head counts the printers once their views are in; other text may name the count too.
    const headShown = `/\\b${options.expectedTiles} printers, \\d+ online/.test(document.body.innerText)`;
    const filtered = options.search !== undefined && options.search !== '';
    // A filtered page shows "6 of 60" beside its places heading; the count changes as printers do.
    const wanted = filtered
      ? `Number(/(\\d+) of ${options.expectedTiles}/.exec(document.body.innerText)?.[1] ?? 1)`
      : `${options.expectedTiles}`;
    const allTiles = `document.querySelectorAll('a[data-out-of-service]').length >= ${wanted}`;

    const started = Date.now();
    let pageShownMs = 0;
    let tilesShownMs = 0;
    try {
      await page.goto(new URL(filtered ? `/?${options.search}` : '/', options.baseUrl).toString());
      await page.waitForFunction(headShown, undefined, { timeout: 120_000 });
      pageShownMs = Date.now() - started;
      // On a phone the printers sit folded in their place; a person opens it.
      const folded = page.getByRole('button', { name: /printers/ }).last();
      if (!(await page.evaluate(allTiles))) {
        const tapped = Date.now();
        await folded.tap();
        await page.waitForFunction(allTiles, undefined, { timeout: 120_000 });
        tilesShownMs = Date.now() - tapped;
      }
    } catch (error) {
      await page.screenshot({ path: options.failureShot, fullPage: true }).catch(() => {});
      const shown = await page
        .locator('a[data-out-of-service]')
        .count()
        .catch(() => -1);
      throw new Error(`${shown} tiles on ${page.url()}: ${String(error)}`);
    }
    const tiles = page.locator('a[data-out-of-service]');
    const tileCount = await tiles.count();
    const pageHeightPx = (await page.evaluate('document.documentElement.scrollHeight')) as number;

    // A minute on the page as the farm changes, with a scroll each way and a tap on a tile.
    await page.evaluate('window.__longTasks = 0');
    counting = true;
    const minuteEnds = Date.now() + 60_000;
    await page.waitForTimeout(15_000);
    await page.mouse.wheel(0, 2_000);
    await page.waitForTimeout(5_000);
    await page.mouse.wheel(0, -2_000);
    await page.waitForTimeout(5_000);
    const target =
      options.tap === undefined || options.tap === ''
        ? tiles.first()
        : tiles.filter({ hasText: new RegExp(`^${options.tap}(?!\\d)`) }).first();
    const nameId = (await target.getAttribute('aria-labelledby')) ?? '';
    const printerName = (await page.evaluate(
      `document.getElementById(${JSON.stringify(nameId)})?.textContent ?? ''`,
    )) as string;
    if (options.tapProfile !== undefined) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
      await cdp.send('Profiler.start');
    }
    const tapAt = (await page.evaluate('window.__touchedAt = null; performance.now()')) as number;
    await target.tap();
    await page.waitForURL(/\/printers\//, { timeout: 30_000 });
    // Checked in each frame, so the time is that of the first frame that draws the page.
    const pageAt = (await (
      await page.waitForFunction(
        `location.pathname.startsWith('/printers/') && document.querySelector('h1')?.textContent?.includes(${JSON.stringify(printerName)}) && performance.now()`,
        undefined,
        { polling: 'raf', timeout: 30_000 },
      )
    ).jsonValue()) as number;
    const printerPageAfterTapMs = Math.round(pageAt - tapAt);
    const touchedAt = (await page.evaluate('window.__touchedAt')) as number | null;
    const printerPageFrames = ((await page.evaluate('window.__frames')) as TapFrame[]).filter(
      (frame) => frame.atMs + frame.durationMs >= (touchedAt ?? tapAt) && frame.atMs <= pageAt,
    );
    const tapReachedPageMs = touchedAt === null ? 0 : Math.round(touchedAt - tapAt);
    const fullAt = (await (
      await page.waitForFunction(
        `document.querySelector('[role=tablist]') !== null && performance.now()`,
        undefined,
        { polling: 'raf', timeout: 30_000 },
      )
    ).jsonValue()) as number;
    const printerPageFullAfterTapMs = Math.round(fullAt - tapAt);
    if (options.tapProfile !== undefined) {
      const { profile } = await cdp.send('Profiler.stop');
      writeFileSync(options.tapProfile, JSON.stringify(profile));
    }
    await page.waitForTimeout(5_000);
    await page.goBack();
    await page.waitForFunction(headShown, undefined, { timeout: 60_000 });
    if (!(await page.evaluate(allTiles))) {
      await page
        .getByRole('button', { name: /printers/ })
        .last()
        .tap();
    }
    await page.waitForFunction(allTiles, undefined, { timeout: 60_000 });
    await page.waitForTimeout(Math.max(0, minuteEnds - Date.now()));
    counting = false;
    const seen = (await page.evaluate(
      '({ longTasks: window.__longTasks, events: window.__events, frames: window.__frames })',
    )) as { longTasks: number; events: Array<[string, number, number]>; frames: TapFrame[] };
    const interactions = seen.events
      .filter(([name]) => ['pointerup', 'click', 'keydown', 'pointerdown'].includes(name))
      .map(([name, ms, at]) => ({ name, ms: Math.round(ms), atMs: Math.round(at) }));
    // The long frames a slow tap ran into, so a run tells what the tap spent its time on.
    const tapFrames = seen.frames.filter((frame) =>
      interactions.some(
        (tap) =>
          tap.ms >= 150 &&
          frame.atMs + frame.durationMs >= tap.atMs &&
          frame.atMs <= tap.atMs + tap.ms,
      ),
    );
    await context.close();
    return {
      cpuSlowdown: options.cpuSlowdown,
      pageShownMs,
      tilesShownMs,
      tiles: tileCount,
      pageHeightPx,
      loadBytes,
      streamBytesPerMinute: streamBytes,
      streamMessagesPerMinute: streamMessages,
      longTasksMsPerMinute: Math.round(seen.longTasks),
      slowestInteractionMs: Math.max(0, ...interactions.map((entry) => entry.ms)),
      printerPageAfterTapMs,
      tapReachedPageMs,
      printerPageFullAfterTapMs,
      interactions,
      tapFrames,
      printerPageFrames,
    };
  } finally {
    await browser.close().catch(() => {});
    stop();
  }
}
