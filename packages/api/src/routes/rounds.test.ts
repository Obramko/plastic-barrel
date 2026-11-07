import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
let lunaSim: MoonrakerSim;
let lunaId: string;
let smokeyId: string;
let farmId: string;
let homeId: string;
let tigerId: string;
let tiger: string;
let stray: string;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator, in a place when one is given. */
async function addPrinter(
  name: string,
  placeId: string | null,
): Promise<{ sim: MoonrakerSim; id: string }> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
    ...(placeId === null ? {} : { placement: { placeId, row: 0, column: 0 } }),
  });
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  return { sim, id: created.id };
}

beforeAll(async () => {
  t = await createTestApp();
  tigerId = (await t.createUser('tiger', 'roar-roar', ['operator'])).id;
  await t.createUser('stray', 'hiss-hiss', []);
  tiger = await t.login('tiger', 'roar-roar');
  stray = await t.login('stray', 'hiss-hiss');
  farmId = (await t.locations.default()).id;
  homeId = (await t.locations.create({ name: 'Home', timeZone: null })).id;
  const sofa = await t.places.create({
    name: 'Sofa',
    kind: 'table',
    rows: 1,
    columns: 1,
    locationId: homeId,
  });
  await t.farm.refreshAll();
  ({ sim: lunaSim, id: lunaId } = await addPrinter('Luna', null));
  ({ id: smokeyId } = await addPrinter('Smokey', sofa.id));
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

type Rounds = {
  locations: Array<{
    locationId: string;
    rounds: Array<{ at: string; latestAt: string; userIds: string[]; printers: unknown[] }>;
  }>;
  advice: Record<string, unknown>;
  onHold: boolean;
  computedAt: string;
};

describe('GET /api/rounds', () => {
  it('returns the visits of two locations under the old name, none where nothing is ready', async () => {
    // The clock stands at Monday 2026-10-26T03:00:00Z; both locations use the farm's zone, UTC.
    await t.schedules.setPersonSchedule(
      tigerId,
      farmId,
      [{ day: 1, from: '08:00', to: '16:00' }],
      t.clock.now(),
    );
    await t.schedules.setPersonSchedule(
      tigerId,
      homeId,
      [{ day: 1, from: '18:00', to: '22:00' }],
      t.clock.now(),
    );
    // Luna ends at 04:00, before the shift: the shift's start clears it. Smokey needs nobody.
    await t.farm.clearNeedsCheck([lunaId, smokeyId]);
    lunaSim.setFileMetadata('laser-mouse.gcode', { estimated_time: 3660 });
    lunaSim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(lunaId)?.remainingS === 3600, 'Luna ETA');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/rounds',
      cookies: { pb_session: tiger },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Rounds;
    expect(body.computedAt).toBe(t.clock.now().toISOString());
    expect(body.advice).toEqual({});
    expect(body.locations.map((location) => location.locationId).sort()).toEqual(
      [farmId, homeId].sort(),
    );
    const rounds = (id: string) =>
      body.locations.find((location) => location.locationId === id)?.rounds;
    expect(rounds(farmId)).toHaveLength(1);
    expect(rounds(farmId)?.[0]).toMatchObject({
      at: '2026-10-26T08:00:00.000Z',
      latestAt: '2026-10-26T08:20:00.000Z',
      userIds: [tigerId],
    });
    expect(rounds(homeId)).toEqual([]);
  });

  it('says when a clearing hold calls nobody to the rounds', async () => {
    const rounds = async () =>
      (
        await t.app.inject({ method: 'GET', url: '/api/rounds', cookies: { pb_session: tiger } })
      ).json() as Rounds;
    expect((await rounds()).onHold).toBe(false);
    await t.farm.setHold({
      note: 'cat show',
      endsAt: null,
      by: { userId: tigerId, username: 'tiger' },
    });
    expect((await rounds()).onHold).toBe(true);
    await t.farm.endHold({ userId: tigerId, username: 'tiger' });
    expect((await rounds()).onHold).toBe(false);
  });

  it('is for people who see printers', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/rounds',
      cookies: { pb_session: stray },
    });
    expect(response.statusCode).toBe(403);
  });
});
