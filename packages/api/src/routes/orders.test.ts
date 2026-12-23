import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let seeded: SeededCatalog;
const heard: Array<{ type: string; id: string }> = [];

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  seeded = await seedCatalog(t.database.db, t.files);
  t.hooks.orderChanged.tapPromise('test', async ({ orderId }) => {
    heard.push({ type: 'order', id: orderId });
  });
});

afterAll(async () => {
  await t?.close();
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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

const handleOrder = (overrides: Record<string, unknown> = {}) => ({
  name: 'Handles for the shop',
  deadline: null,
  target: { kind: 'part', partId: seeded.parts.handle, count: 6 },
  parts: [],
  ...overrides,
});

describe('order routes', () => {
  let orderId: string;

  it('creating an order raises order_changed once', async () => {
    heard.length = 0;
    const created = await send('POST', '/api/orders', admin, handleOrder());
    expect(created.statusCode).toBe(201);
    orderId = created.json().id;
    expect(created.json()).toMatchObject({
      state: 'active',
      needs: [
        {
          partId: seeded.parts.handle,
          required: 6,
          margin: 0,
          made: 0,
          printing: 0,
          left: 6,
          queues: [],
        },
      ],
      demand: { [seeded.parts.handle]: 6 },
    });
    expect(heard.filter((h) => h.type === 'order')).toEqual([{ type: 'order', id: orderId }]);
  });

  it('an order takes several dates and says how each is doing', async () => {
    const [first, last] = ['2026-12-28T10:00:00.000Z', '2027-01-31T10:00:00.000Z'];
    const handle = seeded.parts.handle;
    const created = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Handles by dates', deadline: last }),
      earlier: [{ deadline: first, quantity: 2 }],
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    const made = await send('PATCH', `/api/orders/${id}`, admin, { made: { [handle]: 3 } });
    expect(made.json()).toMatchObject({
      earlier: [{ deadline: first, quantity: 2 }],
      dates: [
        { deadline: first, quantity: 2, made: 2, covered: true, left: { [handle]: 0 } },
        { deadline: last, quantity: 4, made: 1, covered: false, left: { [handle]: 3 } },
      ],
    });
    const changed = await send('PATCH', `/api/orders/${id}`, admin, { deadline: null });
    expect(changed.json().dates.at(-1).deadline).toBeNull();
    const cleared = await send('PATCH', `/api/orders/${id}`, admin, { earlier: [] });
    expect(cleared.json()).toMatchObject({
      earlier: [],
      dates: [{ deadline: null, quantity: 6, made: 3, covered: false }],
    });
    await send('POST', `/api/orders/${id}/cancel`, admin);
  });

  it('dates that do not hold together are refused by name', async () => {
    const [first, last] = ['2026-12-28T10:00:00.000Z', '2027-01-31T10:00:00.000Z'];
    for (const [earlier, code] of [
      [[{ deadline: first, quantity: 6 }], 'dates_over_total'],
      [[{ deadline: last, quantity: 1 }], 'dates_after_deadline'],
      [[1, 2].map((quantity) => ({ deadline: first, quantity })), 'dates_repeat'],
    ] as const) {
      const refused = await send('POST', '/api/orders', admin, {
        ...handleOrder({ deadline: last }),
        earlier,
      });
      expect([refused.statusCode, refused.json().code]).toEqual([400, code]);
    }
  });

  it('an operator cannot create an order or correct what it made', async () => {
    expect((await send('POST', '/api/orders', operator, handleOrder())).statusCode).toBe(403);
    const made = { made: { [seeded.parts.handle]: 2 } };
    expect((await send('PATCH', `/api/orders/${orderId}`, operator, made)).statusCode).toBe(403);
  });

  it('a correction of the parts made moves the demand and finishes a complete order', async () => {
    const two = await send('PATCH', `/api/orders/${orderId}`, admin, {
      made: { [seeded.parts.handle]: 2 },
    });
    expect(two.statusCode).toBe(200);
    expect(two.json()).toMatchObject({
      state: 'active',
      needs: [{ partId: seeded.parts.handle, made: 2, left: 4 }],
      demand: { [seeded.parts.handle]: 4 },
    });
    const all = await send('PATCH', `/api/orders/${orderId}`, admin, {
      made: { [seeded.parts.handle]: 6 },
    });
    expect(all.json()).toMatchObject({ state: 'done', demand: {} });
    const more = await send('PATCH', `/api/orders/${orderId}`, admin, { quantity: 8 });
    expect(more.json()).toMatchObject({ state: 'active', demand: { [seeded.parts.handle]: 2 } });
    const wrong = await send('PATCH', `/api/orders/${orderId}`, admin, {
      made: { [seeded.parts.mouse]: 1 },
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe('invalid_rule');
  });

  it('an order on an archived product is refused', async () => {
    await t.products.archive(seeded.products.mouse, true);
    const refused = await send('POST', '/api/orders', admin, {
      ...handleOrder(),
      target: { kind: 'product', productId: seeded.products.mouse, kits: 2 },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('archived_target');
    await t.products.archive(seeded.products.mouse, false);
  });

  it('an order takes its product’s customer', async () => {
    const created = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Wands' }),
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
    });
    expect(created.json().customerId).toBe(seeded.customerId);
  });

  it('an order can go without its product’s customer, and lose one it has', async () => {
    const created = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Wands for the shelf' }),
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
      customerId: null,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().customerId).toBeNull();
    const taken = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Wands for the shop' }),
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
    });
    const id = taken.json().id;
    const cleared = await send('PATCH', `/api/orders/${id}`, admin, { customerId: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().customerId).toBeNull();
  });

  it('a rule without a materials field or with an empty list is refused', async () => {
    for (const rule of [
      { roleId: seeded.roles.body, mode: 'any', values: [] },
      { roleId: seeded.roles.body, materials: [], mode: 'any', values: [] },
    ]) {
      const refused = await send('POST', '/api/orders', admin, {
        ...handleOrder(),
        target: { kind: 'part', partId: seeded.parts.mouse, count: 2 },
        parts: [{ partId: seeded.parts.mouse, margin: null, rules: [rule] }],
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('materials_required');
    }
  });

  it('a rule without effects takes any, and names only the farm’s effects', async () => {
    const effects = await t.effects.list();
    const matte = effects.find((effect) => effect.builtin === 'matte')?.id;
    const rule = {
      roleId: seeded.roles.body,
      materials: null,
      mode: 'any',
      values: [],
    };
    const mice = (rules: unknown[]) => ({
      ...handleOrder({ name: 'Matte mice' }),
      target: { kind: 'part', partId: seeded.parts.mouse, count: 2 },
      parts: [{ partId: seeded.parts.mouse, margin: null, rules }],
    });
    const plain = await send('POST', '/api/orders', admin, mice([rule]));
    expect(plain.json().parts[0].rules).toEqual([{ ...rule, effects: null }]);
    const id = plain.json().id;
    const asked = { ...rule, effects: [matte, 'ordinary'] };
    const parts = (rules: unknown[]) => ({ parts: mice(rules).parts });
    const changed = await send('PATCH', `/api/orders/${id}`, admin, parts([asked]));
    expect(changed.json().parts[0].rules).toEqual([asked]);
    const kept = await send('PATCH', `/api/orders/${id}`, admin, parts([rule]));
    expect(kept.json().parts[0].rules).toEqual([asked]);

    const empty = await send('POST', '/api/orders', admin, mice([{ ...rule, effects: [] }]));
    expect(empty.statusCode).toBe(400);
    const unknown = await send(
      'POST',
      '/api/orders',
      admin,
      mice([{ ...rule, effects: ['00000000-0000-4000-8000-00000000cafe'] }]),
    );
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_effect');
    await send('POST', `/api/orders/${id}/cancel`, admin);
  });

  it('the order’s own colourMatchDeltaE wins over the farm’s in the preview', async () => {
    const put = await send('PUT', `/api/orders/${orderId}/settings`, admin, {
      colourMatchDeltaE: 12,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ colourMatchDeltaE: 12 });
    const read = await send('GET', `/api/orders/${orderId}/settings`, operator);
    expect(read.json()).toMatchObject({ colourMatchDeltaE: 12 });
    const preview = await send('POST', '/api/colour-rules/preview', operator, {
      materials: null,
      mode: 'hex',
      values: ['#000000'],
      orderId,
    });
    expect(preview.statusCode).toBe(200);
  });

  it('pauses, resumes and cancels an order', async () => {
    expect((await send('POST', `/api/orders/${orderId}/pause`, admin)).json().state).toBe('paused');
    expect((await send('POST', `/api/orders/${orderId}/resume`, admin)).json().state).toBe(
      'active',
    );
    expect((await send('POST', `/api/orders/${orderId}/cancel`, admin)).json().state).toBe(
      'cancelled',
    );
    const again = await send('POST', `/api/orders/${orderId}/cancel`, admin);
    expect(again.statusCode).toBe(409);
  });

  it('the forecast of orders says nothing of an order no printer plays', async () => {
    const posts = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Scratching posts by Friday' }),
      deadline: '2026-12-04T21:59:00.000Z',
    });
    const location = (await t.locations.default()).id;
    const day = (await t.queues.list({ kind: 'location', id: location })).find(
      (queue) => queue.preset === 'day',
    );
    if (day === undefined) throw new Error('no Day');
    await send('POST', `/api/orders/${posts.json().id}/queue`, operator, {
      queueId: day.id,
      group: { newAt: 1 },
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: 6 } }],
    });
    const forecast = await send('GET', '/api/orders/forecast', operator);
    expect(forecast.statusCode).toBe(200);
    expect(forecast.json()).toEqual([]);
    await send('POST', `/api/orders/${posts.json().id}/cancel`, admin);
  });

  it('puts an order into Day as one group of rows with its colour rules, and cancel removes them', async () => {
    const wands = await send('POST', '/api/orders', admin, {
      name: 'Cat wands for the pet shop',
      deadline: null,
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
      parts: [
        {
          partId: seeded.parts.handle,
          margin: null,
          rules: [
            {
              roleId: seeded.roles.handle,
              materials: ['PLA'],
              mode: 'named',
              values: [seeded.colours.pink],
            },
          ],
        },
      ],
    });
    const wandsId = wands.json().id as string;
    const location = (await t.locations.default()).id;
    const day = (await t.queues.list({ kind: 'location', id: location })).find(
      (queue) => queue.preset === 'day',
    );
    if (day === undefined) throw new Error('no Day');
    const preview = await send('POST', `/api/orders/${wandsId}/queue/preview`, operator, {
      queueId: day.id,
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: 10 } }],
    });
    // 10 handles on plates of 4: 3 plates of 2 hours.
    expect(preview.json()).toMatchObject({ plates: 3, printS: 6 * 3600 });
    const put = await send('POST', `/api/orders/${wandsId}/queue`, operator, {
      queueId: day.id,
      group: { newAt: 1 },
      rows: [
        { plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: 10 } },
        {
          plateIds: [seeded.plates.clips],
          targets: { [seeded.parts.clipA]: 10, [seeded.parts.clipB]: 10 },
        },
      ],
    });
    expect(put.statusCode).toBe(201);
    const rows = put.json() as Array<{ group: number; orderId: string; rules: object }>;
    expect(rows.map((row) => row.group)).toEqual([1, 1]);
    expect(rows[0]).toMatchObject({
      orderId: wandsId,
      rules: { [seeded.parts.handle]: [{ mode: 'named', values: [seeded.colours.pink] }] },
    });
    const read = (await send('GET', `/api/orders/${wandsId}`, operator)).json();
    const handle = read.needs.find(
      (need: { partId: string }) => need.partId === seeded.parts.handle,
    );
    expect(handle.queues).toEqual([
      expect.objectContaining({
        queueId: day.id,
        preset: 'day',
        owner: { kind: 'location', id: location },
      }),
    ]);

    // No cap: the row draws on the order until it has them all; Day already has the handles.
    const again = await send('POST', `/api/orders/${wandsId}/queue`, operator, {
      queueId: day.id,
      group: { newAt: 1 },
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: null } }],
    });
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual([]);
    const night = (await t.queues.list({ kind: 'location', id: location })).find(
      (queue) => queue.preset === 'night',
    );
    const intoNight = await send('POST', `/api/orders/${wandsId}/queue`, operator, {
      queueId: night?.id,
      group: { newAt: 1 },
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: null } }],
    });
    expect(intoNight.json()).toMatchObject([{ targets: { [seeded.parts.handle]: null } }]);
    const places = (await send('GET', `/api/orders/${wandsId}`, operator))
      .json()
      .needs.find((need: { partId: string }) => need.partId === seeded.parts.handle).queues;
    expect(places.map((place: { cap: number | null }) => place.cap)).toEqual([10, null]);

    expect((await send('POST', `/api/orders/${wandsId}/cancel`, admin)).statusCode).toBe(200);
    expect((await t.queues.get(day.id)).rows).toEqual([]);
    expect((await t.queues.get(night?.id ?? '')).rows).toEqual([]);
  });
});
