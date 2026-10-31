import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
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
async function addPrinter(name: string, placeId: string | null): Promise<void> {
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
  await addPrinter('Luna', null);
  await addPrinter('Smokey', sofa.id);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

type Rounds = {
  locations: Array<{
    locationId: string;
    rounds: Array<{ at: string; userIds: string[]; printers: unknown[] }>;
  }>;
  advice: Record<string, unknown>;
  onHold: boolean;
  computedAt: string;
};

describe('GET /api/rounds', () => {
  it('returns the rounds of two locations, each from its own presence', async () => {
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
    const at = (id: string) =>
      body.locations.find((location) => location.locationId === id)?.rounds[0];
    expect(at(farmId)).toMatchObject({ at: '2026-10-26T08:00:00.000Z', userIds: [tigerId] });
    expect(at(homeId)).toMatchObject({ at: '2026-10-26T18:00:00.000Z', userIds: [tigerId] });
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
