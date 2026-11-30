import { emptySnapshot, type PrinterView } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from './test-app.ts';

/** Readings of watched printers every 50 ms, of printers on screen every 300 ms. */
const PACE = { liveMs: 50, shownMs: 300, forecastMs: 500 };

let t: TestApp;
let base: string;

beforeAll(async () => {
  t = await createTestApp({ eventsRecheckMs: 60_000, eventsPace: PACE });
  await t.createUser('socks', 'meow-meow', ['viewer']);
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = address.replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
});

let next = 0;

/** A printing printer of its own for each test, so throttle windows do not cross tests. */
function printing(name: string): PrinterView {
  next += 1;
  const snapshot = emptySnapshot('online');
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    name,
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state: 'printing',
    snapshot: {
      ...snapshot,
      heaters: [
        {
          id: 'extruder',
          kind: 'extruder',
          temperature: 214.6,
          target: 215,
          power: 0.4,
          maxPower: 1,
        },
      ],
      job: { ...snapshot.job, state: 'printing', progress: 0.1, printDurationS: 60 },
    },
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: 3600,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    },
  };
}

/** The printer with its nozzle a little warmer and its print a little further. */
function warmer(view: PrinterView, by: number): PrinterView {
  return {
    ...view,
    snapshot: {
      ...view.snapshot,
      heaters: view.snapshot.heaters.map((h) => ({ ...h, temperature: h.temperature + by })),
      job: { ...view.snapshot.job, printDurationS: (view.snapshot.job.printDurationS ?? 0) + by },
    },
    remainingS: (view.remainingS ?? 0) - by,
  };
}

type Message = {
  type: string;
  printer?: PrinterView;
  printers?: Array<{ id: string; heaters: Array<{ temperature: number }>; remainingS: number }>;
};

async function open(): Promise<{ socket: WebSocket; messages: Message[] }> {
  const cookie = await t.login('socks', 'meow-meow');
  const socket = new WebSocket(`${base}/api/events`, {
    headers: { cookie: `pb_session=${cookie}` },
  });
  const messages: Message[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const wholeViews = (messages: Message[], id: string) =>
  messages.filter((m) => m.type === 'printer' && m.printer?.id === id);
const readingsOf = (messages: Message[], id: string) =>
  messages
    .filter((m) => m.type === 'printer_readings')
    .flatMap((m) => m.printers ?? [])
    .filter((r) => r.id === id);

describe('printer readings on the event stream', () => {
  it('sends temperatures and progress together, at the pace of printers on screen', async () => {
    const { socket, messages } = await open();
    const mittens = printing('Mittens');
    await t.hooks.printerUpdated.promise(mittens);
    await waitFor(() => wholeViews(messages, mittens.id).length === 1, 'the whole view');
    const started = Date.now();
    for (let i = 1; i <= 5; i++) {
      await t.hooks.printerUpdated.promise(warmer(mittens, i));
      await wait(20);
    }
    await waitFor(() => readingsOf(messages, mittens.id).length > 0, 'the readings');
    expect(Date.now() - started).toBeGreaterThanOrEqual(PACE.shownMs - 50);
    await wait(PACE.shownMs + 100);
    socket.close();
    // Only the first view went whole; the readings came in one batch, with the latest values.
    expect(wholeViews(messages, mittens.id)).toHaveLength(1);
    const readings = readingsOf(messages, mittens.id);
    expect(readings).toHaveLength(1);
    expect(readings[0]?.heaters[0]?.temperature).toBeCloseTo(219.6);
    expect(readings[0]?.remainingS).toBe(3595);
  });

  it('sends a change of state whole and at once, readings included', async () => {
    const { socket, messages } = await open();
    const pumpkin = printing('Pumpkin');
    await t.hooks.printerUpdated.promise(pumpkin);
    await waitFor(() => wholeViews(messages, pumpkin.id).length === 1, 'the whole view');
    await wait(600);
    await t.hooks.printerUpdated.promise(warmer(pumpkin, 1));
    const paused = { ...warmer(pumpkin, 2), state: 'paused' as const };
    await t.hooks.printerUpdated.promise(paused);
    await waitFor(() => wholeViews(messages, pumpkin.id).length === 2, 'the paused view');
    await wait(PACE.shownMs + 100);
    socket.close();
    expect(wholeViews(messages, pumpkin.id)[1]?.printer?.state).toBe('paused');
    // The paused view carried the newest readings, so no batch follows it.
    expect(readingsOf(messages, pumpkin.id)).toEqual([]);
  });

  it('sends no readings of a printer the client does not show, and sends them when it does', async () => {
    const { socket, messages } = await open();
    const luna = printing('Luna');
    await t.hooks.printerUpdated.promise(luna);
    await waitFor(() => wholeViews(messages, luna.id).length === 1, 'the whole view');
    socket.send(JSON.stringify({ type: 'watch', live: [], shown: [], forecast: false }));
    await wait(50);
    await t.hooks.printerUpdated.promise(warmer(luna, 3));
    await wait(PACE.shownMs + 100);
    expect(readingsOf(messages, luna.id)).toEqual([]);
    // Its state still comes: the farm counts printers it does not show.
    await t.hooks.printerUpdated.promise({ ...luna, state: 'paused' });
    await waitFor(() => wholeViews(messages, luna.id).length === 2, 'the paused view');

    socket.send(JSON.stringify({ type: 'watch', live: [], shown: [luna.id], forecast: false }));
    await waitFor(() => readingsOf(messages, luna.id).length === 1, 'the readings on watch');
    socket.close();
  });

  it('sends the readings of a printer watched live at the live pace', async () => {
    const { socket, messages } = await open();
    const oreo = printing('Oreo');
    await t.hooks.printerUpdated.promise(oreo);
    await waitFor(() => wholeViews(messages, oreo.id).length === 1, 'the whole view');
    socket.send(JSON.stringify({ type: 'watch', live: [oreo.id], shown: [], forecast: false }));
    await waitFor(() => readingsOf(messages, oreo.id).length === 1, 'the readings on watch');
    for (let i = 1; i <= 6; i++) {
      await t.hooks.printerUpdated.promise(warmer(oreo, i));
      await wait(40);
    }
    await wait(PACE.liveMs + 50);
    socket.close();
    // About 240 ms of updates at a 50 ms pace: several batches, where printers on screen get one.
    expect(readingsOf(messages, oreo.id).length).toBeGreaterThanOrEqual(3);
    expect(readingsOf(messages, oreo.id).at(-1)?.remainingS).toBe(3594);
  });

  it('sends the visit forecast again when a client asks for it after leaving it out', async () => {
    const { socket, messages } = await open();
    const forecasts = () => messages.filter((m) => m.type === 'visits').length;
    await waitFor(() => forecasts() === 1, 'the forecast on connect');
    socket.send(JSON.stringify({ type: 'watch', live: [], shown: null, forecast: false }));
    await wait(50);
    socket.send(JSON.stringify({ type: 'watch', live: [], shown: null, forecast: true }));
    await waitFor(() => forecasts() === 2, 'the forecast on watch');
    socket.close();
  });

  it('ignores a watch message it cannot read', async () => {
    const { socket, messages } = await open();
    const ginger = printing('Ginger');
    socket.send('not json');
    socket.send(JSON.stringify({ type: 'watch', live: 'everything' }));
    await t.hooks.printerUpdated.promise(ginger);
    await waitFor(() => wholeViews(messages, ginger.id).length === 1, 'the whole view');
    await t.hooks.printerUpdated.promise(warmer(ginger, 1));
    // Without a watch it reads, the stream keeps sending readings of every printer.
    await waitFor(() => readingsOf(messages, ginger.id).length === 1, 'the readings');
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close();
  });
});
