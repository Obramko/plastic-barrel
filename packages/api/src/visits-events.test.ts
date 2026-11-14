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

type VisitsMessage = {
  type: 'visits';
  forecast: { locations: Array<{ locationId: string; visits: Array<{ at: string }> }> };
};
const visitsIn = (messages: unknown[]) =>
  messages.filter((m) => (m as { type: string }).type === 'visits') as VisitsMessage[];

type VisitMessage = {
  type: 'visit';
  visit: {
    next: unknown;
    inForce: { toleranceMin: number };
    yours: { shouldGoAt: string | null } | null;
  };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('visits on the event stream', () => {
  it('the visits message follows a presence change', async () => {
    const { socket, messages } = await open(tiger);
    await waitFor(() => visitsIn(messages).length === 1, 'the visits on connect');
    // Nobody is scheduled, so the location has no visit yet.
    expect(visitsIn(messages)[0]?.forecast.locations).toEqual([{ locationId: farmId, visits: [] }]);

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
    await waitFor(() => visitsIn(messages).length === 2, 'the visits after the change');
    expect(visitsIn(messages)[1]?.forecast.locations[0]?.visits[0]?.at).toBe(
      '2026-10-26T10:00:00.000Z',
    );
    socket.close();
  });

  it('telemetry alone does not rebuild the inputs', async () => {
    const { socket, messages } = await open(tiger);
    await waitFor(() => visitsIn(messages).length === 1, 'the visits on connect');
    await pause(600);
    // The service files read the farm settings too while they put Luna's files after she came
    // online; that read is not the inputs', so let it finish first.
    await t.serviceFiles.sync(printerId);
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
      expect(visitsIn(messages)).toEqual([]);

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

  it('two viewers get the same plan and their own notes', async () => {
    const mine = (cookie: string, visitIntervalMin: number) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/mine',
        cookies: { pb_session: cookie },
        payload: { visitIntervalMin },
      });
    await mine(admin, 60);
    await t.farm.clearNeedsCheck([printerId], { userId: null, via: 'web' });
    sim.setFileMetadata('laser-mouse.gcode', { estimated_time: 660 });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(printerId)?.remainingS === 600, 'Luna ETA');
    const now = t.clock.now().getTime();
    const shift = await t.app.inject({
      method: 'POST',
      url: '/api/presence/changes',
      cookies: { pb_session: tiger },
      payload: {
        kind: 'coming',
        locationId: farmId,
        from: new Date(now - 60_000).toISOString(),
        to: new Date(now + 3_600_000 * 4).toISOString(),
      },
    });
    expect(shift.statusCode).toBe(201);

    const onShift = await open(tiger);
    const elsewhere = await open(admin);
    const visitIn = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'visit') as VisitMessage[];
    await waitFor(
      () => visitIn(onShift.messages).length === 1 && visitIn(elsewhere.messages).length === 1,
      'both plans on connect',
    );
    const [own] = visitIn(onShift.messages);
    const [other] = visitIn(elsewhere.messages);
    expect(other?.visit.next).toEqual(own?.visit.next);
    expect(own?.visit.yours).toBeNull();
    const called = new Date(now + 3_600_000).toISOString();
    expect(other?.visit.yours?.shouldGoAt).toBe(called);

    // Only the note changes: the plan is the same, and only its viewer hears.
    await mine(admin, 90);
    await waitFor(() => visitIn(elsewhere.messages).length === 2, 'the new note');
    expect(visitIn(elsewhere.messages)[1]?.visit.next).toEqual(own?.visit.next);
    expect(visitIn(elsewhere.messages)[1]?.visit.yours?.shouldGoAt).toBe(
      new Date(now + 5_400_000).toISOString(),
    );
    await pause(600);
    expect(visitIn(onShift.messages)).toHaveLength(1);
    onShift.socket.close();
    elsewhere.socket.close();
  });

  it('the visit plan follows a presence change', async () => {
    const { socket, messages } = await open(tiger);
    const visitIn = () =>
      messages.filter((m) => (m as { type: string }).type === 'visit') as VisitMessage[];
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: tiger },
      payload: { visitToleranceMin: 45 },
    });
    await waitFor(() => visitIn().at(-1)?.visit.inForce.toleranceMin === 45, 'the shift’s value');

    // Tiger leaves: nobody is on shift, so the farm's value is in force again.
    t.clock.advance(60_000);
    const left = await t.app.inject({
      method: 'POST',
      url: '/api/presence/changes',
      cookies: { pb_session: tiger },
      payload: { kind: 'leave_at', at: t.clock.now().toISOString(), locationId: farmId },
    });
    expect(left.statusCode).toBe(201);
    await waitFor(() => visitIn().at(-1)?.visit.inForce.toleranceMin === 30, 'the farm’s value');
    socket.close();
  });
});
