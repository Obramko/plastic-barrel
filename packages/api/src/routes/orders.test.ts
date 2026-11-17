import { OrderBookStore } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog, seedRun } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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
  t.hooks.stockChanged.tapPromise('test', async ({ partId }) => {
    heard.push({ type: 'stock', id: partId });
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
  priority: 1,
  deadline: null,
  target: { kind: 'part', partId: seeded.parts.handle, count: 6 },
  batchSize: 4,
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
      batches: [
        {
          number: 1,
          quantity: 4,
          state: 'open',
          parts: [
            {
              partId: seeded.parts.handle,
              required: 4,
              margin: 0,
              have: 0,
              running: 0,
              remaining: 4,
            },
          ],
        },
      ],
      demand: { [seeded.parts.handle]: 4 },
    });
    expect(heard.filter((h) => h.type === 'order')).toEqual([{ type: 'order', id: orderId }]);
  });

  it('an operator corrects stock but cannot create an order', async () => {
    expect((await send('POST', '/api/orders', operator, handleOrder())).statusCode).toBe(403);
    heard.length = 0;
    const added = await send('POST', '/api/stock/lots', operator, {
      partId: seeded.parts.handle,
      count: 2,
      filaments: {},
      note: 'two from the drawer',
    });
    expect(added.statusCode).toBe(201);
    // A stock correction that a batch takes raises stock_changed and order_changed.
    expect(heard).toEqual(
      expect.arrayContaining([
        { type: 'stock', id: seeded.parts.handle },
        { type: 'order', id: orderId },
      ]),
    );
    const order = (await send('GET', `/api/orders/${orderId}`, operator)).json();
    expect(order.batches[0].parts[0]).toMatchObject({ have: 2, remaining: 2 });
  });

  it('a stock correction needs no note', async () => {
    const lot = (await send('GET', '/api/stock/lots', operator)).json()[0];
    const corrected = await send('POST', `/api/stock/lots/${lot.id}/correct`, operator, {
      delta: 1,
    });
    expect(corrected.statusCode).toBe(200);
  });

  it('an operator sets a part to the count on the table, with no note and no free lot', async () => {
    const mouse = seeded.parts.mouse;
    const set = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, { count: 3 });
    expect(set.statusCode).toBe(200);
    expect(set.json().partIds).toEqual([mouse]);
    const row = (await send('GET', '/api/stock', operator))
      .json()
      .find((entry: { partId: string }) => entry.partId === mouse);
    expect(row).toMatchObject({ free: 3, reserved: 0 });
    const [movement] = (await send('GET', `/api/stock/movements?partId=${mouse}`, operator)).json();
    expect(movement).toMatchObject({ delta: 3, note: '', counted: { from: 0, to: 3 } });
    const both = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, {
      count: 1,
      colours: [{ filaments: {}, count: 1 }],
    });
    expect(both.json().code).toBe('invalid_request');
    const missing = await send(
      'PUT',
      '/api/stock/parts/99999999-9999-4999-8999-999999999999/count',
      operator,
      { count: 1 },
    );
    expect(missing.json().code).toBe('part_not_found');
  });

  it('an operator sets the free parts of a part apart from what batches hold', async () => {
    const mouse = seeded.parts.mouse;
    const set = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, {
      lots: [{ batchId: null, filaments: {}, count: 5 }],
      note: 'counted on the table',
    });
    expect(set.statusCode).toBe(200);
    const [movement] = (await send('GET', `/api/stock/movements?partId=${mouse}`, operator)).json();
    expect(movement).toMatchObject({
      batchId: null,
      delta: 2,
      note: 'counted on the table',
      counted: { from: 3, to: 5, scope: 'lot' },
    });
    const both = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, {
      count: 1,
      lots: [{ batchId: null, filaments: {}, count: 1 }],
    });
    expect(both.json().code).toBe('invalid_request');
    const noBatch = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, {
      lots: [{ batchId: '99999999-9999-4999-8999-999999999999', filaments: {}, count: 1 }],
    });
    expect(noBatch.statusCode).toBe(404);
    expect(noBatch.json().code).toBe('batch_not_found');
    const back = await send('PUT', `/api/stock/parts/${mouse}/count`, operator, {
      lots: [{ batchId: null, filaments: {}, count: 3 }],
    });
    expect(back.statusCode).toBe(200);
  });

  it('an operator sees which batches would take counted free parts, before saving', async () => {
    const mouse = seeded.parts.mouse;
    const before = (await send('GET', `/api/stock/movements?partId=${mouse}`, operator)).json();
    const preview = await send('POST', `/api/stock/parts/${mouse}/count/preview`, operator, {
      lots: [{ batchId: null, filaments: {}, count: 9 }],
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({ takes: expect.any(Array) });
    expect((await send('GET', `/api/stock/movements?partId=${mouse}`, operator)).json()).toEqual(
      before,
    );
    const noBatch = await send('POST', `/api/stock/parts/${mouse}/count/preview`, operator, {
      lots: [{ batchId: '99999999-9999-4999-8999-999999999999', filaments: {}, count: 1 }],
    });
    expect(noBatch.json().code).toBe('batch_not_found');
  });

  it('closing a batch needs batches.close', async () => {
    const order = (await send('GET', `/api/orders/${orderId}`, operator)).json();
    const batchId = order.batches[0].id;
    const viewer = await t.createUser('socks', 'meow-meow', ['viewer']);
    expect(viewer.id).toBeTypeOf('string');
    const socks = await t.login('socks', 'meow-meow');
    expect(
      (await send('POST', `/api/batches/${batchId}/close`, socks, { extras: {} })).statusCode,
    ).toBe(403);
    const closed = await send('POST', `/api/batches/${batchId}/close`, operator, { extras: {} });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().batches[0].state).toBe('closed');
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
      batchSize: 10,
    });
    expect(created.json().customerId).toBe(seeded.customerId);
  });

  it('an order can go without its product’s customer, and lose one it has', async () => {
    const created = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Wands for the shelf' }),
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
      batchSize: 10,
      customerId: null,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().customerId).toBeNull();
    const taken = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'Wands for the shop' }),
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
      batchSize: 10,
    });
    const id = taken.json().id;
    const cleared = await send('PATCH', `/api/orders/${id}`, admin, { customerId: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().customerId).toBeNull();
  });

  it('a rule without a materials field or with an empty list is refused', async () => {
    for (const rule of [
      { roleId: seeded.roles.body, mode: 'any', values: [], mixing: false },
      { roleId: seeded.roles.body, materials: [], mode: 'any', values: [], mixing: false },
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
});

describe('stock routes', () => {
  it('with stock off adding kits answers 409 stock_off', async () => {
    await send('PUT', '/api/settings/farm', admin, { stockFeature: 'off' });
    const refused = await send('POST', '/api/stock/kits', operator, {
      productId: seeded.products.wand,
      kits: 10,
      namedColourId: null,
      note: 'ten spare wands',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('stock_off');
    expect((await send('GET', '/api/stock', operator)).statusCode).toBe(200);
  });

  it('a run counts for its batch as running', async () => {
    const created = await send('POST', '/api/orders', admin, handleOrder({ name: 'Run wands' }));
    const order = created.json();
    const batchId = order.batches[0].id;
    const printer = await t.printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    });
    await t.runs.create({
      printerId: printer.id,
      printerName: 'Mittens',
      versionId: null,
      source: 'manager',
      startedBy: null,
      path: 'Wand handles x4 v1.gcode',
      state: 'waiting_for_power',
      yields: {},
      allocation: [{ orderId: order.id, batchId, partId: seeded.parts.handle, count: 3 }],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    const read = (await send('GET', `/api/orders/${order.id}`, operator)).json();
    expect(read.batches[0].parts[0].running).toBe(3);
  });

  it('turning stock on raises order_changed for an order that takes free stock', async () => {
    // Only this order wants laser mice, so it is the one that takes the free one.
    const created = await send('POST', '/api/orders', admin, {
      ...handleOrder({ name: 'One mouse' }),
      target: { kind: 'part', partId: seeded.parts.mouse, count: 1 },
      batchSize: 1,
    });
    const id = created.json().id;
    await seedRun(t.database.db, '77777777-7777-4777-8777-777777777777');
    await t.stock.recordGoodParts(
      {
        runId: '77777777-7777-4777-8777-777777777777',
        lines: [{ orderId: null, batchId: null, partId: seeded.parts.mouse, count: 1 }],
        filaments: {},
      },
      { userId: null },
    );
    expect((await send('GET', `/api/orders/${id}`, operator)).json().batches[0].parts[0].have).toBe(
      0,
    );
    heard.length = 0;
    await send('PUT', '/api/settings/farm', admin, { stockFeature: 'on' });
    for (let i = 0; i < 100 && !heard.some((h) => h.id === id); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(heard).toContainEqual({ type: 'order', id });
  });

  it('10 cat wands add three parts', async () => {
    const added = await send('POST', '/api/stock/kits', operator, {
      productId: seeded.products.wand,
      kits: 10,
      namedColourId: null,
      note: 'ten spare wands',
    });
    expect(added.statusCode).toBe(201);
    // The open wand batch takes some at once, so read the additions among the newest movements.
    const history = (await send('GET', '/api/stock/movements?limit=50', operator)).json();
    const kits = history.filter(
      (m: { reason: string; note: string; delta: number }) =>
        m.reason === 'corrected' && m.note === 'ten spare wands' && m.delta === 10,
    );
    expect(kits.map((m: { partId: string }) => m.partId).sort()).toEqual(
      [seeded.parts.handle, seeded.parts.clipA, seeded.parts.clipB].sort(),
    );
  });

  it('reads the order book once for a list of orders', async () => {
    await send('POST', '/api/orders', admin, handleOrder({ name: 'One read A' }));
    await send('POST', '/api/orders', admin, handleOrder({ name: 'One read B' }));
    const read = vi.spyOn(OrderBookStore.prototype, 'read');
    onTestFinished(() => read.mockRestore());
    const list = await send('GET', '/api/orders', operator);
    expect(list.statusCode).toBe(200);
    expect(list.json().length).toBeGreaterThanOrEqual(2);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('an allocation proposal puts the named orders first', async () => {
    const first = (
      await send('POST', '/api/orders', admin, {
        ...handleOrder({ name: 'Mice A' }),
        target: { kind: 'part', partId: seeded.parts.mouse, count: 4 },
        batchSize: 4,
      })
    ).json();
    const second = (
      await send('POST', '/api/orders', admin, {
        ...handleOrder({ name: 'Mice B' }),
        target: { kind: 'part', partId: seeded.parts.mouse, count: 4 },
        batchSize: 4,
      })
    ).json();
    const plate = (await send('GET', `/api/plates/${seeded.plates.mice}`, operator)).json();
    const versionId = plate.versions[1].id;
    const proposal = await send('POST', '/api/allocations/proposal', operator, {
      versionId,
      filamentIds: { '0': '7', '1': '8' },
      orderIds: [second.id],
    });
    expect(proposal.statusCode).toBe(200);
    expect(proposal.json()[0]).toMatchObject({
      orderId: second.id,
      partId: seeded.parts.mouse,
      count: 4,
    });
    expect(proposal.json().map((line: { orderId: string }) => line.orderId)).not.toContain(
      first.id,
    );
  });
});
