import type { BedMeasurement } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let id: string;
let otherId: string;

const DAY_MS = 24 * 3600 * 1000;
const now = new Date('2026-10-26T03:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);

function measurement(
  printerId: string,
  startedAt: Date,
  fields: Partial<BedMeasurement> = {},
): Omit<BedMeasurement, 'id'> {
  return {
    printerId,
    kind: 'controlled',
    outcome: 'done',
    trigger: 'manual',
    startedAt,
    durationS: 1500,
    bedTemperatureC: 60,
    nozzleTemperatureC: null,
    matrix: [
      [0, 0.1],
      [0.2, 0.67],
    ],
    min: [10, 10],
    max: [200, 200],
    deviationMm: 0.67,
    limitMm: 0.5,
    error: null,
    ...fields,
  };
}

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  const create = async (name: string) => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
    });
    return created.json().id as string;
  };
  id = await create('Mittens');
  otherId = await create('Luna');
  await t.bedMeasurements.add(measurement(id, daysAgo(10), { kind: 'quick', trigger: null }));
  await t.bedMeasurements.add(measurement(id, daysAgo(3)));
  await t.bedMeasurements.add(
    measurement(id, daysAgo(1), {
      outcome: 'failed',
      matrix: null,
      min: null,
      max: null,
      deviationMm: null,
      limitMm: null,
      error: 'The bed heater did not reach its temperature',
    }),
  );
  await t.bedMeasurements.add(measurement(id, daysAgo(400)));
  await t.bedMeasurements.add(measurement(otherId, daysAgo(2)));
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

const history = (session: string, printerId = id, query = '') =>
  t.app.inject({
    method: 'GET',
    url: `/api/printers/${printerId}/bed-measurements${query}`,
    cookies: { pb_session: session },
  });

describe('the bed measurement history', () => {
  it('lets a viewer read it, newest first and within the last year', async () => {
    const response = await history(viewer);
    expect(response.statusCode).toBe(200);
    const items = response.json().items as Array<{ startedAt: string }>;
    expect(items.map((item) => item.startedAt)).toEqual([
      daysAgo(1).toISOString(),
      daysAgo(3).toISOString(),
      daysAgo(10).toISOString(),
    ]);
  });

  it('shows the summary of each measurement and never its points', async () => {
    const { items } = (await history(admin)).json();
    expect(items[1]).toEqual({
      id: expect.any(String),
      kind: 'controlled',
      outcome: 'done',
      trigger: 'manual',
      startedAt: daysAgo(3).toISOString(),
      durationS: 1500,
      bedTemperatureC: 60,
      nozzleTemperatureC: null,
      deviationMm: 0.67,
      limitMm: 0.5,
      error: null,
    });
    expect(items[0]).toMatchObject({
      outcome: 'failed',
      deviationMm: null,
      error: 'The bed heater did not reach its temperature',
    });
    expect(items[2]).toMatchObject({ kind: 'quick', trigger: null });
    expect(JSON.stringify(items)).not.toMatch(/matrix|points|"min"|"max"|printerId/);
  });

  it('keeps to the measurements of one printer', async () => {
    const { items } = (await history(admin, otherId)).json();
    expect(items).toHaveLength(1);
  });

  it('filters by kind', async () => {
    const controlled = (await history(admin, id, '?kind=controlled')).json().items;
    expect(controlled.map((item: { kind: string }) => item.kind)).toEqual([
      'controlled',
      'controlled',
    ]);
    const quick = (await history(admin, id, '?kind=quick')).json().items;
    expect(quick).toHaveLength(1);
  });

  it('cuts the list at the limit, newest kept', async () => {
    const { items } = (await history(admin, id, '?limit=2')).json();
    expect(items.map((item: { startedAt: string }) => item.startedAt)).toEqual([
      daysAgo(1).toISOString(),
      daysAgo(3).toISOString(),
    ]);
  });

  it('reaches further back with since and stops at before', async () => {
    const all = (await history(admin, id, `?since=${daysAgo(500).toISOString()}`)).json().items;
    expect(all).toHaveLength(4);
    const window = (
      await history(
        admin,
        id,
        `?since=${daysAgo(10).toISOString()}&before=${daysAgo(3).toISOString()}`,
      )
    ).json().items;
    expect(window.map((item: { startedAt: string }) => item.startedAt)).toEqual([
      daysAgo(10).toISOString(),
    ]);
  });

  it.each([
    ['a limit of zero', '?limit=0'],
    ['a limit over 5000', '?limit=5001'],
    ['a limit that is no number', '?limit=many'],
    ['an unknown kind', '?kind=sloppy'],
    ['a since that is no time', '?since=yesterday'],
    ['a before that is no time', '?before=soon'],
  ])('refuses %s', async (_, query) => {
    const response = await history(admin, id, query);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('answers 404 for a printer that does not exist', async () => {
    const response = await history(admin, '00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
  });

  it('refuses a token without printers.view', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'cat-bot', permissions: ['printers.operate'] },
    });
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/bed-measurements`,
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('the latest bed meshes', () => {
  const latest = (session: string, printerId = id) =>
    t.app.inject({
      method: 'GET',
      url: `/api/printers/${printerId}/bed-measurements/latest`,
      cookies: { pb_session: session },
    });

  it('gives a viewer the newest mesh of each kind with its points and area', async () => {
    const response = await latest(viewer);
    expect(response.statusCode).toBe(200);
    const { controlled, quick } = response.json();
    // The failed run of a day ago has no mesh, so the one of three days ago stands.
    expect(controlled).toEqual({
      id: expect.any(String),
      kind: 'controlled',
      outcome: 'done',
      trigger: 'manual',
      startedAt: daysAgo(3).toISOString(),
      durationS: 1500,
      bedTemperatureC: 60,
      nozzleTemperatureC: null,
      deviationMm: 0.67,
      limitMm: 0.5,
      error: null,
      points: [
        [0, 0.1],
        [0.2, 0.67],
      ],
      areaMin: [10, 10],
      areaMax: [200, 200],
    });
    expect(quick).toMatchObject({ kind: 'quick', startedAt: daysAgo(10).toISOString() });
  });

  it('answers null for a kind the printer has no mesh of', async () => {
    const { controlled, quick } = (await latest(admin, otherId)).json();
    expect(controlled).toMatchObject({ startedAt: daysAgo(2).toISOString() });
    expect(quick).toBeNull();
  });

  it('answers 404 for a printer that does not exist', async () => {
    const response = await latest(admin, '00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
  });
});
