import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { type ForecastOut, forecastKey } from './visits-forecast.ts';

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
let admin: string;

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
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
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

type Forecast = {
  locations: Array<{
    locationId: string;
    visits: Array<{
      opensAt: string;
      at: string;
      windowEndsAt: string | null;
      userIds: string[];
      printers: unknown[];
    }>;
  }>;
  advice: Record<string, unknown>;
  onHold: boolean;
  computedAt: string;
};

describe('GET /api/visits/forecast', () => {
  it('returns the visits of two locations, each from its own presence', async () => {
    // The clock stands at Monday 2026-10-26T03:00:00Z; both locations use the farm's zone, UTC.
    // Through the API, which drops the scheduler inputs read so far, as a person would set it.
    for (const [locationId, from, to] of [
      [farmId, '08:00', '16:00'],
      [homeId, '18:00', '22:00'],
    ]) {
      const set = await t.app.inject({
        method: 'PUT',
        url: `/api/schedules/me/${locationId}`,
        cookies: { pb_session: tiger },
        payload: { weekly: [{ day: 1, from, to }] },
      });
      expect(set.statusCode).toBe(200);
    }
    // Luna ends at 04:00, before the shift: the shift's start clears it. Smokey needs nobody.
    await t.farm.clearNeedsCheck([lunaId, smokeyId], { userId: null, via: 'web' });
    lunaSim.setFileMetadata('laser-mouse.gcode', { estimated_time: 3660 });
    lunaSim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(lunaId)?.remainingS === 3600, 'Luna ETA');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visits/forecast',
      cookies: { pb_session: tiger },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Forecast;
    expect(body.computedAt).toBe(t.clock.now().toISOString());
    expect(body.advice).toEqual({});
    expect(body.locations.map((location) => location.locationId).sort()).toEqual(
      [farmId, homeId].sort(),
    );
    const visits = (id: string) =>
      body.locations.find((location) => location.locationId === id)?.visits;
    expect(visits(farmId)).toEqual([
      {
        locationId: farmId,
        opensAt: '2026-10-26T08:00:00.000Z',
        at: '2026-10-26T08:00:00.000Z',
        windowEndsAt: '2026-10-26T16:00:00.000Z',
        userIds: [tigerId],
        printers: [
          expect.objectContaining({
            printerId: lunaId,
            action: 'clear',
            readyAt: '2026-10-26T04:00:00.000Z',
            likelyNext: null,
          }),
        ],
      },
    ]);
    // Nothing is ready at home, so its stretch of presence makes no visit.
    expect(visits(homeId)).toEqual([]);
  });

  it('leaves out a blocked printer unless blocked prints call people', async () => {
    const send = (method: 'DELETE' | 'POST' | 'PUT', url: string, payload?: object) =>
      t.app.inject({ method, url, cookies: { pb_session: admin }, ...(payload && { payload }) });
    const farmVisits = async () => {
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/visits/forecast',
        cookies: { pb_session: tiger },
      });
      const { locations } = response.json() as Forecast;
      return locations.find((location) => location.locationId === farmId)?.visits;
    };
    expect(await farmVisits()).toHaveLength(1);
    const set = await send('POST', '/api/print-blocks', {
      scope: { kind: 'farm' },
      note: 'cat nap',
      timing: {
        kind: 'once',
        from: t.clock.now().toISOString(),
        until: '2026-10-26T12:00:00.000Z',
      },
    });
    expect(set.statusCode).toBe(201);
    expect(await farmVisits()).toEqual([]);
    await send('PUT', '/api/settings/farm', { blockedPrintsCall: 'on' });
    expect(await farmVisits()).toHaveLength(1);
    await send('PUT', '/api/settings/farm', { blockedPrintsCall: 'off' });
    await send('DELETE', `/api/print-blocks/${set.json().block.id}`);
    expect(await farmVisits()).toHaveLength(1);
  });

  it('says when a clearing hold calls nobody to the visits', async () => {
    const forecast = async () =>
      (
        await t.app.inject({
          method: 'GET',
          url: '/api/visits/forecast',
          cookies: { pb_session: tiger },
        })
      ).json() as Forecast;
    expect((await forecast()).onHold).toBe(false);
    await t.farm.setHold({
      note: 'cat show',
      endsAt: null,
      by: { userId: tigerId, username: 'tiger' },
    });
    expect((await forecast()).onHold).toBe(true);
    await t.farm.endHold({ userId: tigerId, username: 'tiger' });
    expect((await forecast()).onHold).toBe(false);
  });

  it('advises on a spool that runs out in the running print', async () => {
    // Luna prints until 04:00 and her spool runs out about half an hour from now; nobody comes
    // before 08:00.
    await t.farm.noteSpoolRunout(lunaId, {
      atPrintS: 60,
      fromS: 60 + 1800,
      toS: 60 + 2400,
      untilEnd: false,
      tool: null,
      likely: null,
    });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visits/forecast',
      cookies: { pb_session: tiger },
    });
    const { advice } = response.json() as Forecast;
    expect(advice[lunaId]).toEqual({
      advice: 'change_now',
      idleS: expect.any(Number),
      runoutAt: t.farm.view(lunaId)?.spoolRunout?.from.toISOString(),
    });
    // The swap waits for the 08:00 visit.
    expect((advice[lunaId] as { idleS: number }).idleS).toBeGreaterThanOrEqual(4.5 * 3600);
    await t.farm.noteSpoolRunout(lunaId, null);
  });

  it('is for people who see printers', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visits/forecast',
      cookies: { pb_session: stray },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('forecastKey', () => {
  const MIN = 60_000;
  const start = new Date('2026-10-26T14:31:00.000Z');
  const later = (ms: number) => new Date(start.getTime() + ms);

  /** A printer waits with someone there: the visit is due now, the next one hangs off it. */
  function dueNow(now: Date, printerId = 'luna'): ForecastOut {
    const after = (minutes: number) => new Date(now.getTime() + minutes * MIN);
    return {
      locations: [
        {
          locationId: 'farm',
          visits: [
            {
              locationId: 'farm',
              opensAt: new Date(start.getTime() - 30 * MIN),
              at: now,
              windowEndsAt: new Date('2026-10-26T18:00:00.000Z'),
              userIds: ['tiger'],
              printers: [
                {
                  printerId,
                  action: 'clear',
                  readyAt: new Date(start.getTime() - 30 * MIN),
                  doneAt: after(3),
                  likelyNext: null,
                },
                // A paused print needs its spool now, whenever now is.
                {
                  printerId: 'socks',
                  action: 'spool_change',
                  readyAt: now,
                  doneAt: after(6),
                  likelyNext: null,
                },
              ],
            },
            {
              locationId: 'farm',
              opensAt: new Date('2026-10-26T15:00:00.000Z'),
              // The minimum interval counts from the visit before it.
              at: after(120),
              windowEndsAt: new Date('2026-10-26T18:00:00.000Z'),
              userIds: ['tiger'],
              printers: [
                {
                  printerId: 'tiger',
                  action: 'clear',
                  readyAt: new Date('2026-10-26T15:00:00.000Z'),
                  doneAt: after(123),
                  likelyNext: null,
                },
              ],
            },
          ],
        },
      ],
      advice: {},
      onHold: false,
      computedAt: now,
    };
  }

  /** The same farm with the visit still ahead, at `at`. */
  function ahead(at: Date, computedAt: Date): ForecastOut {
    const forecast = dueNow(computedAt);
    const [location] = forecast.locations;
    const [visit] = location?.visits ?? [];
    if (location === undefined || visit === undefined) throw new Error('no visit');
    const printers = visit.printers.map((printer) => ({ ...printer, doneAt: at }));
    return { ...forecast, locations: [{ ...location, visits: [{ ...visit, at, printers }] }] };
  }

  it('a visit due now keeps its key as the minutes pass', () => {
    expect(forecastKey(dueNow(later(5 * MIN)))).toBe(forecastKey(dueNow(start)));
  });

  it('a visit due now changes its key when its printers change', () => {
    expect(forecastKey(dueNow(start, 'mittens'))).not.toBe(forecastKey(dueNow(start)));
  });

  it('a visit ahead keeps its key while its time stands', () => {
    const at = later(30 * MIN);
    expect(forecastKey(ahead(at, later(MIN)))).toBe(forecastKey(ahead(at, start)));
  });

  it('a visit ahead changes its key when its time moves', () => {
    expect(forecastKey(ahead(later(40 * MIN), start))).not.toBe(
      forecastKey(ahead(later(30 * MIN), start)),
    );
  });

  it('a visit that comes due changes its key once', () => {
    expect(forecastKey(dueNow(start))).not.toBe(
      forecastKey(ahead(later(MIN), new Date(start.getTime() - MIN))),
    );
  });
});
