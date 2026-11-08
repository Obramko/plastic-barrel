import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let operator: string;
let viewer: string;
const heard: string[] = [];
const heardOrders: string[] = [];
const NOBODY = '00000000-0000-4000-8000-000000000000';

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
  viewer = await t.login('socks', 'meow-meow');
  t.hooks.queueChanged.tapPromise('test', async ({ queueId }) => {
    heard.push(queueId);
  });
  t.hooks.orderChanged.tapPromise('test', async ({ orderId }) => {
    heardOrders.push(orderId);
  });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

/** Back to the one queue "Main" with no printers. */
beforeEach(async () => {
  heard.length = 0;
  heardOrders.length = 0;
  for (const queue of await t.queues.list()) {
    if (queue.name !== 'Main') await t.queues.remove(queue.id, await mainId());
  }
  await t.queues.setPrinters(await mainId(), []);
  for (const printer of await t.printers.list()) await t.queues.setServing(printer.id, []);
});

async function mainId(): Promise<string> {
  const main = (await t.queues.list()).find((queue) => queue.name === 'Main');
  if (main === undefined) throw new Error('Main is gone');
  return main.id;
}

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

async function addPrinter(name: string, extra: Record<string, unknown> = {}) {
  const response = await send('POST', '/api/printers', admin, {
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
    ...extra,
  });
  return response;
}

describe('queue routes', () => {
  it('lists the one queue Main to anyone signed in', async () => {
    const response = await send('GET', '/api/queues', viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        id: expect.any(String),
        name: 'Main',
        priority: 1,
        partsOrder: 'balanced_kits',
        customerId: null,
        printerIds: [],
      },
    ]);
  });

  it('an operator cannot create a queue', async () => {
    const response = await send('POST', '/api/queues', operator, { name: 'Cat Café' });
    expect(response.statusCode).toBe(403);
    expect(await t.queues.list()).toHaveLength(1);
  });

  it('creates, changes, orders and removes queues, and says so on the event stream', async () => {
    const created = await send('POST', '/api/queues', admin, {
      name: 'Cat Café',
      partsOrder: 'part_by_part',
    });
    expect(created.statusCode).toBe(201);
    const cafe = created.json();
    expect(cafe).toMatchObject({ name: 'Cat Café', priority: 2, partsOrder: 'part_by_part' });
    expect(heard).toEqual([cafe.id]);

    const renamed = await send('PATCH', `/api/queues/${cafe.id}`, admin, {
      name: 'Cat Café orders',
      partsOrder: 'balanced_kits',
    });
    expect(renamed.json()).toMatchObject({ name: 'Cat Café orders', partsOrder: 'balanced_kits' });

    const main = await mainId();
    heard.length = 0;
    const reordered = await send('PUT', '/api/queues/order', admin, { ids: [cafe.id, main] });
    expect(reordered.statusCode).toBe(200);
    expect(reordered.json().map((queue: { id: string }) => queue.id)).toEqual([cafe.id, main]);
    expect(heard.sort()).toEqual([cafe.id, main].sort());

    const partial = await send('PUT', '/api/queues/order', admin, { ids: [cafe.id] });
    expect(partial.statusCode).toBe(400);
    expect(partial.json().code).toBe('order_mismatch');

    heard.length = 0;
    const removed = await send('DELETE', `/api/queues/${cafe.id}?moveTo=${main}`, admin);
    expect(removed.statusCode).toBe(204);
    expect(heard.sort()).toEqual([cafe.id, main].sort());
    expect(await t.queues.list()).toHaveLength(1);
  });

  it('deleting with moveTo the same queue is refused', async () => {
    const cafe = (await t.queues.create({ name: 'Cat Café' })).id;
    const same = await send('DELETE', `/api/queues/${cafe}?moveTo=${cafe}`, admin);
    expect(same.statusCode).toBe(409);
    expect(same.json().code).toBe('same_queue');
    const unknown = await send('DELETE', `/api/queues/${cafe}?moveTo=${NOBODY}`, admin);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_queue');
    expect((await send('DELETE', `/api/queues/${NOBODY}?moveTo=${cafe}`, admin)).statusCode).toBe(
      404,
    );
    const main = await mainId();
    await t.queues.remove(cafe, main);
    const last = await send('DELETE', `/api/queues/${main}?moveTo=${main}`, admin);
    expect(last.statusCode).toBe(409);
    expect(last.json().code).toBe('last_queue');
    expect(await t.queues.list()).toHaveLength(1);
  });

  it('removing a queue raises order_changed for the orders it moved', async () => {
    const main = await mainId();
    const cafe = (await t.queues.create({ name: 'Cat Café' })).id;
    const part = await t.database.db
      .insertInto('parts')
      .values({ name: 'Feather clip A', image_id: null, archived_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const order = await t.database.db
      .insertInto('orders')
      .values({
        name: 'Cat wands',
        queue_id: cafe,
        priority: 1,
        part_id: part.id,
        quantity: 10,
        batch_size: 10,
        state: 'active',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const removed = await send('DELETE', `/api/queues/${cafe}?moveTo=${main}`, admin);
    expect(removed.statusCode).toBe(204);
    expect(heardOrders).toEqual([order.id]);
  });

  it('answers an unknown customer, queue and printer with a 4xx and a code', async () => {
    const main = await mainId();
    const customer = await send('POST', '/api/queues', admin, {
      name: 'Cat Café',
      customerId: NOBODY,
    });
    expect(customer.statusCode).toBe(400);
    expect(customer.json().code).toBe('unknown_customer');
    const patched = await send('PATCH', `/api/queues/${main}`, admin, { customerId: NOBODY });
    expect(patched.statusCode).toBe(400);
    expect(patched.json().code).toBe('unknown_customer');
    expect(
      (await send('PATCH', `/api/queues/${NOBODY}`, admin, { name: 'Ghost' })).statusCode,
    ).toBe(404);
    const printers = await send('PUT', `/api/queues/${main}/printers`, admin, {
      printerIds: [NOBODY],
    });
    expect(printers.statusCode).toBe(400);
    expect(printers.json().code).toBe('unknown_printer');
    expect(
      (await send('PUT', `/api/queues/${NOBODY}/printers`, admin, { printerIds: [] })).statusCode,
    ).toBe(404);
    expect(await t.queues.list()).toHaveLength(1);
  });

  it('chooses the printers of a queue and the queues of a printer', async () => {
    const created = await addPrinter('Mittens', { queueIds: [] });
    expect(created.statusCode).toBe(201);
    const mittens = created.json().id as string;
    const main = await mainId();
    const cafe = (await t.queues.create({ name: 'Cat Café' })).id;
    heard.length = 0;

    const served = await send('PUT', `/api/queues/${cafe}/printers`, admin, {
      printerIds: [mittens],
    });
    expect(served.statusCode).toBe(200);
    expect(served.json().printerIds).toEqual([mittens]);
    expect(heard).toEqual([cafe]);

    heard.length = 0;
    const moved = await send('PUT', `/api/printers/${mittens}/queues`, admin, {
      queueIds: [main],
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().map((queue: { id: string }) => queue.id)).toEqual([main]);
    expect(heard.sort()).toEqual([main, cafe].sort());
    expect((await t.queues.list()).map((queue) => queue.printerIds)).toEqual([[mittens], []]);

    const unknownQueue = await send('PUT', `/api/printers/${mittens}/queues`, admin, {
      queueIds: [main, NOBODY],
    });
    expect(unknownQueue.statusCode).toBe(400);
    expect(unknownQueue.json().code).toBe('unknown_queue');
    expect((await t.queues.list()).map((queue) => queue.printerIds)).toEqual([[mittens], []]);
    expect(
      (await send('PUT', `/api/printers/${NOBODY}/queues`, admin, { queueIds: [] })).statusCode,
    ).toBe(404);
    expect(
      (await send('PUT', `/api/printers/${mittens}/queues`, operator, { queueIds: [] })).statusCode,
    ).toBe(403);
  });

  it('a printer created without queues serves the top queue', async () => {
    const cafe = (await t.queues.create({ name: 'Cat Café' })).id;
    const main = await mainId();
    await t.queues.reorder([cafe, main]);
    const created = await addPrinter('Whiskers');
    expect(created.statusCode).toBe(201);
    const whiskers = created.json().id as string;
    expect((await t.queues.list()).map((queue) => queue.printerIds)).toEqual([[whiskers], []]);
    expect(heard).toEqual([cafe]);
  });

  it('a printer created with an empty list serves none', async () => {
    const created = await addPrinter('Luna', { queueIds: [] });
    expect(created.statusCode).toBe(201);
    expect((await t.queues.list()).flatMap((queue) => queue.printerIds)).toEqual([]);
  });

  it('a printer created with queues serves them, and an unknown queue refuses it', async () => {
    const main = await mainId();
    const cafe = (await t.queues.create({ name: 'Cat Café' })).id;
    const refused = await addPrinter('Socks', { queueIds: [cafe, NOBODY] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('unknown_queue');
    expect((await t.printers.list()).some((printer) => printer.name === 'Socks')).toBe(false);
    const created = await addPrinter('Socks', { queueIds: [cafe] });
    expect(created.statusCode).toBe(201);
    const socks = created.json().id as string;
    expect((await t.queues.list()).map((queue) => [queue.id, queue.printerIds])).toEqual([
      [main, []],
      [cafe, [socks]],
    ]);
  });
});
