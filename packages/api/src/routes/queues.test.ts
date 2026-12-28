import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let seeded: SeededCatalog;
let admin: string;
let operator: string;
let starter: string;
let viewer: string;
let catRoom: string;
const heard: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  seeded = await seedCatalog(t.database.db, t.files);
  // The forecast plans only plates that start without a person (rethink spec 6.5b).
  for (const profile of await t.colours.listProfiles()) {
    await t.colours.linkProfile(profile.id, ['7']);
  }
  await t.accounts.createRole('starters', {
    labels: { en: 'Starters' },
    permissions: ['prints.start', 'printers.view'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('ginger', 'mew-mew-mew', ['starters']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
  starter = await t.login('ginger', 'mew-mew-mew');
  viewer = await t.login('socks', 'meow-meow');
  catRoom = (await t.locations.default()).id;
  t.hooks.queueChanged.tapPromise('test', async ({ queueId }) => {
    heard.push(queueId);
  });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

beforeEach(async () => {
  heard.length = 0;
  await send('PUT', '/api/settings/farm', admin, { schedulerMode: 'off' });
  await t.database.db.deleteFrom('queue_rows').execute();
  await t.database.db.deleteFrom('queues').where('preset', 'is', null).execute();
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: unknown,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

async function queueOf(preset: string): Promise<string> {
  const list = (await send('GET', `/api/locations/${catRoom}/queues`, viewer)).json() as Array<{
    id: string;
    preset: string | null;
  }>;
  const found = list.find((queue) => queue.preset === preset);
  if (found === undefined) throw new Error(`no ${preset}`);
  return found.id;
}

async function mittens(): Promise<string> {
  const existing = (await t.printers.list()).find((printer) => printer.name === 'Mittens');
  if (existing !== undefined) return existing.id;
  const response = await send('POST', '/api/printers', admin, {
    name: 'Mittens',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  return (response.json() as { id: string }).id;
}

/** Tabby, a printer of the seeded profile on the simulator; made once. */
async function tabby(): Promise<string> {
  const existing = (await t.printers.list()).find((printer) => printer.name === 'Tabby');
  if (existing !== undefined) return existing.id;
  const response = await send('POST', '/api/printers', admin, {
    name: 'Tabby',
    baseUrl: sim.url,
    apiKey: 'cat-key',
    profileId: seeded.printerProfileId,
  });
  return (response.json() as { id: string }).id;
}

const handles = (group: unknown = { newAt: 1 }) => ({
  plateIds: [seeded.plates.handles],
  targets: { [seeded.parts.handle]: 66 },
  rules: {},
  group,
});

describe('queue routes', () => {
  it('lists a location’s four queues to a viewer', async () => {
    const response = await send('GET', `/api/locations/${catRoom}/queues`, viewer);
    expect(response.statusCode).toBe(200);
    expect(
      (
        response.json() as Array<{ preset: string; conditions: { children: { type: string }[] } }>
      ).map((queue) => [queue.preset, queue.conditions.children.map((child) => child.type)]),
    ).toEqual([
      ['manual', []],
      ['day', ['here']],
      ['night', ['away', 'spoolLasts']],
      ['rest', []],
    ]);
  });

  it('an operator adds rows to Day but cannot rename it; an admin can', async () => {
    const day = await queueOf('day');
    const added = await send('POST', `/api/queues/${day}/rows`, operator, handles());
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({
      group: 1,
      progress: { [seeded.parts.handle]: { target: 66, made: 0, printing: 0, left: 66 } },
      done: false,
    });
    expect(heard).toContain(day);
    expect(
      (await send('PATCH', `/api/queues/${day}`, operator, { name: 'Sunny' })).statusCode,
    ).toBe(403);
    const renamed = await send('PATCH', `/api/queues/${day}`, admin, { name: 'Sunny' });
    expect(renamed.json()).toMatchObject({ preset: 'day', name: 'Sunny' });
    await send('PATCH', `/api/queues/${day}`, admin, { name: null });
  });

  it('a row from an order with no cap reads back with the order counter', async () => {
    const day = await queueOf('day');
    const order = await t.database.db
      .insertInto('orders')
      .values({ name: 'Cat wands', part_id: seeded.parts.handle, quantity: 40, state: 'active' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const added = await send('POST', `/api/queues/${day}/rows`, operator, {
      ...handles(),
      orderId: order.id,
      targets: { [seeded.parts.handle]: null },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({
      targets: { [seeded.parts.handle]: null },
      progress: {
        [seeded.parts.handle]: {
          target: null,
          left: 40,
          order: { needed: 40, made: 0, printing: 0, left: 40 },
        },
      },
    });
    await t.database.db.deleteFrom('queue_rows').execute();
    await t.database.db.deleteFrom('orders').where('id', '=', order.id).execute();
  });

  it('Change takes a row out of its order with a count of its own', async () => {
    const day = await queueOf('day');
    const order = await t.database.db
      .insertInto('orders')
      .values({ name: 'Cat wands', part_id: seeded.parts.handle, quantity: 40, state: 'active' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const added = await send('POST', `/api/queues/${day}/rows`, operator, {
      ...handles(),
      orderId: order.id,
      targets: { [seeded.parts.handle]: null },
    });
    const id = (added.json() as { id: string }).id;
    const taken = await send('PATCH', `/api/queue-rows/${id}`, operator, {
      orderId: null,
      targets: { [seeded.parts.handle]: 8 },
    });
    expect(taken.statusCode).toBe(200);
    expect(taken.json()).toMatchObject({
      orderId: null,
      progress: { [seeded.parts.handle]: { left: 8 } },
    });
    await t.database.db.deleteFrom('queue_rows').execute();
    await t.database.db.deleteFrom('orders').where('id', '=', order.id).execute();
  });

  it('a viewer cannot add rows', async () => {
    const day = await queueOf('day');
    expect((await send('POST', `/api/queues/${day}/rows`, viewer, handles())).statusCode).toBe(403);
  });

  it('Manual cannot be renamed or deleted', async () => {
    const manual = await queueOf('manual');
    const renamed = await send('PATCH', `/api/queues/${manual}`, admin, { name: 'Mine' });
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json()).toMatchObject({ code: 'manual_fixed' });
    expect((await send('DELETE', `/api/queues/${manual}`, admin)).statusCode).toBe(409);
  });

  it('a queue has a colour: its own or the first its neighbours lack', async () => {
    const day = await send('PATCH', `/api/queues/${await queueOf('day')}`, admin, {
      colour: '#a1b2c3',
    });
    expect(day.json()).toMatchObject({ preset: 'day', colour: '#a1b2c3' });
    await send('PATCH', `/api/queues/${await queueOf('day')}`, admin, { colour: 'series-1' });
    const created = await send('POST', '/api/queues', admin, {
      owner: { kind: 'location', id: catRoom },
      name: 'Gift sets',
    });
    expect(created.json()).toMatchObject({ colour: 'series-2' });
    const id = (created.json() as { id: string }).id;
    const wrong = await send('PATCH', `/api/queues/${id}`, admin, { colour: 'teal' });
    expect(wrong.statusCode).toBe(400);
    await send('DELETE', `/api/queues/${id}`, admin);
  });

  it('a queue keeps its tree of conditions whole, set by those who change its conditions', async () => {
    const created = await send('POST', '/api/queues', admin, {
      owner: { kind: 'location', id: catRoom },
      name: 'Weekend',
    });
    const id = (created.json() as { id: string }).id;
    expect(created.json()).toMatchObject({
      conditions: { type: 'group', op: 'and', not: false, children: [] },
    });
    const barsik = '00000000-0000-4000-8000-0000000000b1';
    // (Sat, Sun and while someone is here) or (Mon–Fri and only Barsik), not in December's window.
    const conditions = {
      type: 'group',
      op: 'or',
      not: false,
      children: [
        {
          type: 'group',
          op: 'and',
          not: false,
          children: [
            { type: 'days', not: false, days: [6, 7] },
            { type: 'here', not: false },
          ],
        },
        {
          type: 'group',
          op: 'and',
          not: false,
          children: [
            { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
            { type: 'only', not: false, userIds: [barsik] },
            {
              type: 'window',
              not: true,
              from: '2026-12-01T08:00:00.000Z',
              to: '2026-12-05T20:00:00.000Z',
            },
          ],
        },
      ],
    };
    expect((await send('PATCH', `/api/queues/${id}`, operator, { conditions })).statusCode).toBe(
      403,
    );
    const changed = await send('PATCH', `/api/queues/${id}`, admin, { conditions });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ conditions });
    const listed = (await send('GET', `/api/locations/${catRoom}/queues`, viewer)).json() as Array<{
      id: string;
      conditions: unknown;
    }>;
    expect(listed.find((queue) => queue.id === id)?.conditions).toEqual(conditions);
    const refused = async (tree: unknown) => {
      const answer = await send('PATCH', `/api/queues/${id}`, admin, { conditions: tree });
      return [answer.statusCode, (answer.json() as { code: string }).code];
    };
    const root = (...children: unknown[]) => ({ type: 'group', op: 'and', not: false, children });
    expect(await refused(root({ type: 'someOf', not: false, userIds: [] }))).toEqual([
      400,
      'bad_condition',
    ]);
    expect(await refused(root({ type: 'purrs', not: false }))).toEqual([400, 'bad_condition']);
    expect(
      await refused(
        root({
          type: 'window',
          not: false,
          from: '2026-12-05T20:00:00Z',
          to: '2026-12-01T08:00:00Z',
        }),
      ),
    ).toEqual([400, 'bad_window']);
    const many = root(...Array.from({ length: 50 }, () => ({ type: 'here', not: false })));
    expect(await refused(many)).toEqual([400, 'too_many']);
    await send('DELETE', `/api/queues/${id}`, admin);
  });

  it('whoever starts prints lays out a printer’s own queues, not the location’s', async () => {
    const printer = await mittens();
    const created = await send('POST', '/api/queues', starter, {
      owner: { kind: 'printer', id: printer },
      name: 'Long prints',
      conditions: {
        type: 'group',
        op: 'and',
        not: false,
        children: [{ type: 'away', not: false }],
      },
    });
    expect(created.statusCode).toBe(201);
    const queueId = (created.json() as { id: string }).id;
    expect(
      (await send('PUT', `/api/printers/${printer}/own-queues-only`, starter, { on: true }))
        .statusCode,
    ).toBe(204);
    expect((await send('POST', `/api/queues/${queueId}/rows`, starter, handles())).statusCode).toBe(
      201,
    );
    const location = await send('POST', '/api/queues', starter, {
      owner: { kind: 'location', id: catRoom },
      name: 'Weekend',
    });
    expect(location.statusCode).toBe(403);
    const walk = (await send('GET', `/api/printers/${printer}/queues`, viewer)).json() as {
      ownOnly: boolean;
      own: Array<{ name: string | null; preset: string | null }>;
    };
    expect(walk.ownOnly).toBe(true);
    expect(walk.own.map((queue) => queue.preset ?? queue.name)).toEqual(['manual', 'Long prints']);
    const own = await send('GET', `/api/printers/${printer}/queues?part=own`, viewer);
    expect(own.json()).toEqual({ ...walk, location: [] });
    await send('PUT', `/api/printers/${printer}/own-queues-only`, starter, { on: false });
  });

  it('refuses plates of other parts in one row', async () => {
    const day = await queueOf('day');
    const response = await send('POST', `/api/queues/${day}/rows`, operator, {
      ...handles(),
      plateIds: [seeded.plates.handles, seeded.plates.mice],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'mixed_parts' });
  });

  it('a row’s rule asks for effects the farm has, and keeps them when a change leaves them out', async () => {
    const day = await queueOf('day');
    const matte = (await t.effects.list()).find((effect) => effect.builtin === 'matte')?.id;
    const rule = { roleId: seeded.roles.handle, materials: null, mode: 'any', values: [] };
    const rules = (effects?: unknown) => ({
      rules: {
        [seeded.parts.handle]: [effects === undefined ? rule : { ...rule, effects }],
      },
    });
    const added = await send('POST', `/api/queues/${day}/rows`, operator, {
      ...handles(),
      ...rules([matte]),
    });
    expect(added.json()).toMatchObject(rules([matte]));
    const id = added.json().id;
    const kept = await send('PATCH', `/api/queue-rows/${id}`, operator, rules());
    expect(kept.json()).toMatchObject(rules([matte]));
    const any = await send('PATCH', `/api/queue-rows/${id}`, operator, rules(null));
    expect(any.json()).toMatchObject(rules(null));
    const unknown = await send('PATCH', `/api/queue-rows/${id}`, operator, rules(['shiny']));
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_effect');
    const colour = await send('PATCH', `/api/queue-rows/${id}`, operator, {
      rules: {
        [seeded.parts.handle]: [
          { ...rule, mode: 'named', values: ['00000000-0000-4000-8000-00000000cafe'] },
        ],
      },
    });
    expect(colour.statusCode).toBe(400);
    expect(colour.json().code).toBe('unknown_colour');
    const empty = await send('PATCH', `/api/queue-rows/${id}`, operator, rules([]));
    expect(empty.statusCode).toBe(400);
    await send('DELETE', `/api/queue-rows/${id}`, operator);
  });

  it('moves a row into a new group between two others', async () => {
    const day = await queueOf('day');
    const first = (await send('POST', `/api/queues/${day}/rows`, operator, handles())).json() as {
      id: string;
    };
    await send('POST', `/api/queues/${day}/rows`, operator, {
      plateIds: [seeded.plates.mice],
      targets: { [seeded.parts.mouse]: 20 },
      rules: {},
      group: { newAt: 2 },
    });
    const clips = (
      await send('POST', `/api/queues/${day}/rows`, operator, {
        plateIds: [seeded.plates.clips],
        targets: { [seeded.parts.clipA]: 24, [seeded.parts.clipB]: 24 },
        rules: {},
        group: { join: 1 },
      })
    ).json() as { id: string };
    const moved = await send('PUT', `/api/queue-rows/${clips.id}/place`, operator, {
      group: { newAt: 2 },
    });
    expect(moved.json()).toMatchObject({ group: 2 });
    const rows = (
      (await send('GET', `/api/locations/${catRoom}/queues`, viewer)).json() as Array<{
        id: string;
        rows: Array<{ id: string; group: number }>;
      }>
    ).find((queue) => queue.id === day)?.rows;
    expect(rows?.map((row) => row.group)).toEqual([1, 2, 3]);
    expect(rows?.[0]?.id).toBe(first.id);
    expect((await send('DELETE', `/api/queue-rows/${first.id}`, operator)).statusCode).toBe(204);
  });

  it('the next row of a printer takes Manual first and passes over Day without presence', async () => {
    const tabby = await send('POST', '/api/printers', admin, {
      name: 'Tabby',
      baseUrl: sim.url,
      apiKey: 'cat-key',
      profileId: seeded.printerProfileId,
    });
    const printer = (tabby.json() as { id: string }).id;
    const day = await queueOf('day');
    await send('POST', `/api/queues/${day}/rows`, operator, handles());
    const nobody = (
      await send('GET', `/api/printers/${printer}/next-row?asIfOn=true`, viewer)
    ).json();
    expect(nobody.decision).toMatchObject({ kind: 'nothing', outcome: 'suggested' });
    expect(nobody.decision.passedOver).toContainEqual(
      expect.objectContaining({
        queue: { id: day, name: null, preset: 'day' },
        why: 'conditions',
        tried: expect.objectContaining({
          conditions: {
            type: 'group',
            op: 'and',
            not: false,
            children: [{ type: 'here', not: false }],
          },
          result: { pass: false, children: [{ pass: false }] },
        }),
      }),
    );

    const manual = await queueOf('manual');
    const caps = (
      await send('POST', `/api/queues/${manual}/rows`, operator, handles({ newAt: 1 }))
    ).json() as { id: string };
    const next = (
      await send('GET', `/api/printers/${printer}/next-row?asIfOn=true`, viewer)
    ).json();
    expect(next.decision.start).toMatchObject({
      queue: { id: manual },
      rowId: caps.id,
      plateId: seeded.plates.handles,
    });

    type Listed = Array<{ id: string; end: { plates: number } | null }>;
    const queuesUrl = `/api/locations/${catRoom}/queues`;
    // Auto starts off: no queue has an end (rethink spec 11.6c).
    const offList = (await send('GET', queuesUrl, viewer)).json() as Listed;
    expect(offList.every((queue) => queue.end === null)).toBe(true);
    await send('PUT', '/api/settings/farm', admin, { schedulerMode: 'on' });
    const list = (await send('GET', queuesUrl, viewer)).json() as Listed;
    expect(list.find((queue) => queue.id === manual)?.end).toMatchObject({ plates: 17 });
    const rest = await queueOf('rest');
    expect(list.find((queue) => queue.id === rest)?.end ?? null).toBeNull();
  });

  it('the time bars of a location: printers, the forecast of its queues, runs, presence and queues', async () => {
    const printer = await tabby();
    const manual = await queueOf('manual');
    const row = (
      await send('POST', `/api/queues/${manual}/rows`, operator, handles({ newAt: 1 }))
    ).json() as { id: string };

    const offBars = (await send('GET', `/api/locations/${catRoom}/time-bars`, viewer)).json();
    // Auto starts off: no scheduler runs, so the bars hold no forecast (rethink spec 11.6c).
    expect(offBars).toMatchObject({ off: true, starts: [] });
    await send('PUT', '/api/settings/farm', admin, { schedulerMode: 'on' });
    const response = await send('GET', `/api/locations/${catRoom}/time-bars`, viewer);
    expect(response.statusCode).toBe(200);
    const bars = response.json();
    expect(bars.off).toBe(false);
    expect(bars.printers).toContainEqual(expect.objectContaining({ id: printer, name: 'Tabby' }));
    const own = bars.starts.filter((start: { printerId: string }) => start.printerId === printer);
    expect(own.length).toBeGreaterThan(1);
    expect(own[0]).toMatchObject({
      queueId: manual,
      rowId: row.id,
      plateId: seeded.plates.handles,
      plateName: expect.any(String),
      clearedAt: expect.any(String),
    });
    expect(Date.parse(bars.from)).toBeLessThanOrEqual(Date.parse(bars.now));
    expect(Date.parse(bars.until) - Date.parse(bars.from)).toBe(31 * 86_400_000);
    expect(bars.queues.map((queue: { id: string }) => queue.id)).toContain(manual);
    expect(bars.runs).toEqual([]);
    expect(bars.presence).toEqual([]);
    // No presence known: the forecast clears every plate when it is ready, by no planned visit.
    expect(bars.visits).toEqual([]);
    const preview = await send(
      'GET',
      `/api/locations/${catRoom}/time-bars?toleranceMin=15`,
      viewer,
    );
    expect(preview.statusCode).toBe(200);
    expect(
      (await send('GET', `/api/locations/${catRoom}/time-bars?toleranceMin=999`, viewer))
        .statusCode,
    ).toBe(400);

    expect((await send('GET', `/api/locations/${catRoom}/time-bars`, starter)).statusCode).toBe(
      403,
    );
    const unknown = await send(
      'GET',
      '/api/locations/00000000-0000-4000-8000-000000000000/time-bars',
      viewer,
    );
    expect(unknown.statusCode).toBe(404);
  });

  it('the history of a location by range, for those who see its queues', async () => {
    const printer = await tabby();
    const now = t.clock.now();
    const back = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
    const run = await t.runs.create({
      printerId: printer,
      printerName: 'Tabby',
      versionId: null,
      source: 'external',
      startedBy: null,
      path: 'laser-mouse.gcode',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: back(5),
    });
    await t.runs.setState(run.id, 'ended', back(4), { outcome: 'error', reason: 'cat hair' });
    const url = (from: Date, to: Date, location = catRoom) =>
      `/api/locations/${location}/history?from=${from.toISOString()}&to=${to.toISOString()}`;
    const response = await send('GET', url(back(24), now), viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ oldestAt: back(5).toISOString(), settled: false });
    expect(response.json().runs).toEqual([
      expect.objectContaining({
        printerId: printer,
        runId: run.id,
        plateName: 'laser-mouse.gcode',
        startedAt: back(5).toISOString(),
        endedAt: back(4).toISOString(),
        outcome: 'error',
        reason: 'cat hair',
        waiting: true,
        parts: null,
      }),
    ]);
    expect((await send('GET', url(back(24), now), starter)).statusCode).toBe(403);
    expect((await send('GET', url(now, back(24)), viewer)).json().code).toBe('invalid_request');
    expect((await send('GET', url(back(32 * 24), now), viewer)).statusCode).toBe(400);
    const nowhere = '00000000-0000-4000-8000-000000000000';
    expect((await send('GET', url(back(24), now, nowhere), viewer)).statusCode).toBe(404);
  });

  it('the time bars know presence for the whole month, so Day plates go on past two days', async () => {
    await tabby();
    await send('PUT', '/api/settings/farm', admin, { schedulerMode: 'on' });
    const weekly = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '08:00', to: '18:00' }));
    expect(
      (await send('PUT', `/api/locations/${catRoom}/hours`, admin, { weekly, breaks: [] }))
        .statusCode,
    ).toBe(200);
    const day = await queueOf('day');
    await send('POST', `/api/queues/${day}/rows`, operator, {
      ...handles(),
      targets: { [seeded.parts.handle]: 5000 },
    });
    const bars = (await send('GET', `/api/locations/${catRoom}/time-bars`, viewer)).json();
    expect(bars.presence.length).toBeGreaterThanOrEqual(28);
    // Its plates are cleared by visits the forecast plans, each inside presence.
    expect(bars.visits.length).toBeGreaterThan(0);
    for (const visit of bars.visits as Array<{ at: string }>) {
      const at = Date.parse(visit.at);
      expect(
        bars.presence.some(
          (window: { from: string; to: string }) =>
            Date.parse(window.from) <= at && at <= Date.parse(window.to),
        ),
      ).toBe(true);
    }
    const now = Date.parse(bars.now);
    const late = bars.starts.filter(
      (start: { printAt: string }) => Date.parse(start.printAt) > now + 7 * 86_400_000,
    );
    expect(late.length).toBeGreaterThan(0);
    // The queue's end plays the same presence: as many Day plates in its 28 days.
    const list = (await send('GET', `/api/locations/${catRoom}/queues`, viewer)).json() as Array<{
      id: string;
      end: { plates: number } | null;
    }>;
    const inEnd = bars.starts.filter(
      (start: { queueId: string; printAt: string }) =>
        start.queueId === day && Date.parse(start.printAt) <= now + 28 * 86_400_000,
    );
    // Two reads a few milliseconds apart may differ by the one plate on the 28 days' edge.
    const plates = list.find((queue) => queue.id === day)?.end?.plates ?? 0;
    expect(Math.abs(plates - inEnd.length)).toBeLessThanOrEqual(1);
    await send('PUT', `/api/locations/${catRoom}/hours`, admin, { weekly: [], breaks: [] });
  });

  it('pauses a queue, a row, a part and a product, until a time or until resumed (rethink spec 11.7)', async () => {
    const day = await queueOf('day');
    const row = (await send('POST', `/api/queues/${day}/rows`, operator, handles())).json() as {
      id: string;
    };
    // An operator lays out rows, so pauses rows and parts, but not a location's queue.
    expect(
      (await send('PUT', `/api/pauses/queue/${day}`, operator, { until: null })).statusCode,
    ).toBe(403);
    expect((await send('PUT', `/api/pauses/queue/${day}`, admin, { until: null })).statusCode).toBe(
      200,
    );
    const until = new Date(t.clock.now().getTime() + 3_600_000).toISOString();
    const paused = await send('PUT', `/api/pauses/row/${row.id}`, operator, { until });
    expect(paused.json()).toMatchObject({ kind: 'row', targetId: row.id, until, by: 'tiger' });
    expect(
      (await send('PUT', `/api/pauses/part/${seeded.parts.handle}`, operator, { until: null }))
        .statusCode,
    ).toBe(200);
    const listed = (await send('GET', '/api/pauses', viewer)).json().pauses;
    expect(listed.map((one: { kind: string }) => one.kind)).toEqual(['queue', 'row', 'part']);
    expect((await send('DELETE', `/api/pauses/queue/${day}`, admin)).statusCode).toBe(204);
    expect((await send('DELETE', `/api/pauses/queue/${day}`, admin)).statusCode).toBe(404);
    expect(
      (
        await send('PUT', `/api/pauses/row/${row.id}`, operator, {
          until: t.clock.now().toISOString(),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await send('PUT', '/api/pauses/row/00000000-0000-4000-8000-00000000dead', operator, {
          until: null,
        })
      ).statusCode,
    ).toBe(404);
    await send('DELETE', `/api/pauses/row/${row.id}`, operator);
    await send('DELETE', `/api/pauses/part/${seeded.parts.handle}`, operator);
  });

  it('splits 20 of a row into Manual, the rest stays (rethink spec 11.7d)', async () => {
    const day = await queueOf('day');
    const manual = await queueOf('manual');
    const row = (await send('POST', `/api/queues/${day}/rows`, operator, handles())).json() as {
      id: string;
    };
    const split = await send('POST', `/api/queue-rows/${row.id}/split`, operator, {
      queueId: manual,
      parts: { [seeded.parts.handle]: 20 },
    });
    expect(split.statusCode).toBe(200);
    expect(split.json().row.targets).toEqual({ [seeded.parts.handle]: 46 });
    expect(split.json().split).toMatchObject({
      queueId: manual,
      targets: { [seeded.parts.handle]: 20 },
    });
    const tooMany = await send('POST', `/api/queue-rows/${row.id}/split`, operator, {
      parts: { [seeded.parts.handle]: 46 },
    });
    expect(tooMany.json().code).toBe('too_many');
  });

  it('the rows whose colour rules a printer’s spool does not meet: none with a hand-entered filament', async () => {
    const printer = await tabby();
    const manual = await queueOf('manual');
    await send('POST', `/api/queues/${manual}/rows`, operator, handles({ newAt: 1 }));
    // Tabby's filament is typed by hand: the player takes every row for it, whatever the rules.
    const refusals = await send('GET', `/api/printers/${printer}/row-colour-refusals`, viewer);
    expect(refusals.statusCode).toBe(200);
    expect(refusals.json()).toEqual({ rowIds: [] });
    const unknown = await send(
      'GET',
      '/api/printers/00000000-0000-4000-8000-00000000cafe/row-colour-refusals',
      viewer,
    );
    expect(unknown.statusCode).toBe(404);
  });
});
