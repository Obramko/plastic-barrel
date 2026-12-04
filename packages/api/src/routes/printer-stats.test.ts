import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let viewer: string;
let mittens: string;
let socks: string;

const DAY_MS = 24 * 3600 * 1000;
const HOUR_S = 3600;

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  const admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  const create = async (name: string) =>
    (
      await t.app.inject({
        method: 'POST',
        url: '/api/printers',
        cookies: { pb_session: admin },
        payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
      })
    ).json().id as string;
  mittens = await create('Mittens');
  socks = await create('Socks');
  const now = t.clock.now().getTime();
  // Both were on the farm long before the period.
  await sql`update printers set created_at = ${new Date(now - 100 * DAY_MS)}`.execute(
    t.database.db,
  );
  const run = (
    printerId: string,
    daysAgo: number,
    outcome: string,
    rejects: Record<string, number>,
  ) =>
    // An hour of printing, then half an hour until the plate was cleared.
    sql`insert into print_runs
      (printer_id, printer_name, source, state, outcome, yields, rejects, printed_s, reached_at, created_at, settled_at)
      values (${printerId}, 'cat', 'manager', 'ended', ${outcome}, '{"mouse": 8}'::jsonb,
        ${JSON.stringify(rejects)}::jsonb, 3600,
        ${JSON.stringify({ ended: new Date(now - daysAgo * DAY_MS + HOUR_S * 1000).toISOString() })}::jsonb,
        ${new Date(now - daysAgo * DAY_MS)},
        ${new Date(now - daysAgo * DAY_MS + 1.5 * HOUR_S * 1000)})`.execute(t.database.db);
  await run(mittens, 2, 'complete', { mouse: 2 });
  await run(mittens, 3, 'error', {});
  await run(mittens, 50, 'complete', { mouse: 8 });
  await sql`insert into bed_measurements (printer_id, kind, outcome, trigger, started_at, duration_s, deviation_mm)
    values (${mittens}, 'controlled', 'done', 'automatic', ${new Date(now - DAY_MS)}, 240, 0.12)`.execute(
    t.database.db,
  );
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

const stats = (query = '') =>
  t.app.inject({
    method: 'GET',
    url: `/api/printer-stats${query}`,
    cookies: { pb_session: viewer },
  });

describe('printer statistics', () => {
  it('gives every printer its runs of the last 30 days and its mileage', async () => {
    const response = await stats();
    expect(response.statusCode).toBe(200);
    const { days, items } = response.json();
    expect(days).toBe(30);
    expect(items).toEqual(
      expect.arrayContaining([
        {
          printerId: mittens,
          ended: 2,
          failed: 1,
          parts: 8,
          rejected: 2,
          prints: 2,
          printedS: 3 * 3600,
          filamentMm: 0,
          lastCheckedAt: null,
          configChangedAt: null,
          time: {
            periodS: 30 * 24 * HOUR_S,
            printingS: 2 * HOUR_S,
            waitingS: HOUR_S,
            unavailableS: 0,
            idleS: 30 * 24 * HOUR_S - 3 * HOUR_S,
          },
          bed: { measureS: 240, firstMm: null, lastMm: null },
        },
        expect.objectContaining({
          printerId: socks,
          ended: 0,
          prints: 0,
          time: expect.objectContaining({ printingS: 0, idleS: 30 * 24 * HOUR_S }),
          bed: { measureS: null, firstMm: null, lastMm: null },
        }),
      ]),
    );
  });

  it('takes a longer period', async () => {
    const { items } = (await stats('?days=90')).json();
    expect(items.find((item: { printerId: string }) => item.printerId === mittens)).toMatchObject({
      ended: 3,
      parts: 16,
      rejected: 10,
    });
  });

  it('refuses a period it does not offer', async () => {
    expect((await stats('?days=0')).statusCode).toBe(400);
    expect((await stats('?days=400')).statusCode).toBe(400);
  });
});
