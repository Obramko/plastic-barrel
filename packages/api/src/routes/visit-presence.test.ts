import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
let farmId: string;
let tiger: string;
let socks: string;
const ids: Record<string, string> = {};

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator, with a print that needs `remainingS` more. */
async function addPrinting(name: string, remainingS: number): Promise<void> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  await t.farm.clearNeedsCheck([created.id], { userId: null, via: 'web' });
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: remainingS + 60 });
  sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(created.id)?.remainingS === remainingS, `${name} ETA`);
}

/** Sets the schedule through the API, so presence is announced and the stored inputs are dropped. */
async function schedule(weekly: object[]): Promise<void> {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/schedules/me/${farmId}`,
    cookies: { pb_session: tiger },
    payload: { weekly },
  });
  expect(response.statusCode).toBe(200);
}

async function plan(session: string) {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/visit',
    cookies: { pb_session: session },
  });
  expect(response.statusCode).toBe(200);
  return response.json().locations[0].plan;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  tiger = await t.login('tiger', 'roar-roar');
  socks = await t.login('socks', 'meow-meow');
  farmId = (await t.locations.default()).id;
  const mine = (session: string, visitToleranceMin: number) =>
    t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: session },
      payload: { visitToleranceMin },
    });
  await mine(tiger, 45);
  await mine(socks, 15);
  // The clock stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC: 16:00 now.
  t.clock.advance(13 * 3_600_000);
  await addPrinting('Mittens', 19 * 60);
  await addPrinting('Luna', 61 * 60);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/visit with presence', () => {
  it('a location without presence data has no near misses and the farm’s values in force', async () => {
    const body = await plan(tiger);
    expect(body.inForce).toEqual({
      toleranceMin: 20,
      intervalMin: 0,
      idleAllowance: 0,
      clearMinS: 15,
    });
    expect(body.next.canGoAt).toBe('2026-10-26T16:19:00.000Z');
    expect(body.nearMisses).toEqual([]);
    expect(body.yours).toEqual({
      canGoAt: '2026-10-26T17:00:45.000Z',
      shouldGoAt: '2026-10-26T17:00:45.000Z',
    });
  });

  it('plans with the values of the people on shift, and notes the caller’s own times', async () => {
    await schedule([
      { day: 1, from: '08:00', to: '20:00' },
      { day: 2, from: '08:00', to: '20:00' },
    ]);
    const body = await plan(socks);
    expect(body.toleranceMin).toBe(15);
    expect(body.inForce.toleranceMin).toBe(45);
    expect(body.next.canGoAt).toBe('2026-10-26T17:00:45.000Z');
    expect(body.next.printers.map((p: { name: string }) => p.name)).toEqual(['Mittens', 'Luna']);
    expect(body.yours).toEqual({
      canGoAt: '2026-10-26T16:19:00.000Z',
      shouldGoAt: '2026-10-26T16:19:00.000Z',
    });
    expect(body.nearMisses).toEqual([]);
  });

  it('yours is null when the caller’s values give the same times', async () => {
    const body = await plan(tiger);
    expect(body.next.canGoAt).toBe('2026-10-26T17:00:45.000Z');
    expect(body.yours).toBeNull();
  });

  it('names a near miss with when the farm empties and when the printer would be cleared', async () => {
    await schedule([
      { day: 1, from: '08:00', to: '17:00' },
      { day: 2, from: '08:00', to: '17:00' },
    ]);
    const body = await plan(socks);
    expect(body.nearMisses).toEqual([
      {
        id: ids.Luna,
        name: 'Luna',
        readyAt: '2026-10-26T17:01:00.000Z',
        leavesAt: '2026-10-26T17:00:00.000Z',
        clearedAt: '2026-10-27T08:00:00.000Z',
      },
    ]);
    // The visit never moves or drops a printer for that (ruling 2).
    expect(body.next.canGoAt).toBe('2026-10-26T17:00:45.000Z');
    expect(body.next.printers.map((p: { name: string }) => p.name)).toEqual(['Mittens', 'Luna']);
  });
});
