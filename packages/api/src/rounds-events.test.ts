import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let base: string;
let sim: MoonrakerSim;
let printerId: string;
let farmId: string;
let tiger: string;
let admin: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  tiger = await t.login('tiger', 'roar-roar');
  admin = await t.login('whiskers', 'purr-purr');
  farmId = (await t.locations.default()).id;
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  const created = await t.printers.create({
    adapter: 'moonraker',
    name: 'Luna',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  printerId = created.id;
  await t.farm.reload(printerId);
  await waitFor(() => t.farm.view(printerId)?.needsCheck !== null, 'Luna online');
  base = (await t.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open(cookie: string): Promise<{ socket: WebSocket; messages: unknown[] }> {
  const socket = new WebSocket(`${base}/api/events`, {
    headers: { cookie: `pb_session=${cookie}` },
  });
  const messages: unknown[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages };
}

type RoundsMessage = {
  type: 'rounds';
  forecast: { locations: Array<{ locationId: string; rounds: Array<{ at: string }> }> };
};
const roundsIn = (messages: unknown[]) =>
  messages.filter((m) => (m as { type: string }).type === 'rounds') as RoundsMessage[];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('rounds on the event stream', () => {
  it('the rounds message follows a presence change', async () => {
    const { socket, messages } = await open(tiger);
    await waitFor(() => roundsIn(messages).length === 1, 'the rounds on connect');
    // Nobody is scheduled, so the location has no round yet.
    expect(roundsIn(messages)[0]?.forecast.locations).toEqual([{ locationId: farmId, rounds: [] }]);

    const said = await t.app.inject({
      method: 'POST',
      url: '/api/presence/changes',
      cookies: { pb_session: tiger },
      payload: {
        kind: 'coming',
        locationId: farmId,
        from: '2026-10-26T10:00:00Z',
        to: '2026-10-26T12:00:00Z',
      },
    });
    expect(said.statusCode).toBe(201);
    await waitFor(() => roundsIn(messages).length === 2, 'the rounds after the change');
    expect(roundsIn(messages)[1]?.forecast.locations[0]?.rounds[0]?.at).toBe(
      '2026-10-26T10:00:00.000Z',
    );
    socket.close();
  });

  it('telemetry alone does not rebuild the inputs', async () => {
    const { socket, messages } = await open(tiger);
    await waitFor(() => roundsIn(messages).length === 1, 'the rounds on connect');
    await pause(600);
    const reads = [
      vi.spyOn(t.schedules, 'peopleAt'),
      vi.spyOn(t.schedules, 'changes'),
      vi.spyOn(t.schedules, 'pruneChanges'),
    ];
    const settingsRead = vi.spyOn(t.settings, 'farm');
    const total = () =>
      [...reads, settingsRead].reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    const before = total();
    try {
      messages.length = 0;
      sim.setStatus({ heater_bed: { target: 60 } });
      await waitFor(
        () =>
          messages.some(
            (m) =>
              (m as { type: string }).type === 'printer' &&
              (
                m as { printer: { snapshot: { heaters: Array<{ target: number }> } } }
              ).printer.snapshot.heaters.some((h) => h.target === 60),
          ),
        'the heater update',
      );
      await pause(600);
      expect(total()).toBe(before);
      expect(roundsIn(messages)).toEqual([]);

      // A setting does rebuild them, and so does presence.
      await t.app.inject({
        method: 'PUT',
        url: '/api/settings/farm',
        cookies: { pb_session: admin },
        payload: { visitToleranceMin: 30 },
      });
      await waitFor(() => total() > before, 'the inputs read again after a setting change');
      const afterSetting = total();
      await t.app.inject({
        method: 'POST',
        url: '/api/presence/changes',
        cookies: { pb_session: tiger },
        payload: { kind: 'stay_until', until: '2026-10-26T20:00:00Z', locationId: farmId },
      });
      await waitFor(() => total() > afterSetting, 'the inputs read again after a presence change');
    } finally {
      for (const spy of [...reads, settingsRead]) spy.mockRestore();
      socket.close();
    }
  });
});
