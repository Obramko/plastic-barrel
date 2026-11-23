import { FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { OrderRepository, OrderRuleError } from './orders.ts';
import { PartRepository } from './parts.ts';
import { ProductRepository } from './products.ts';
import { QueueRepository } from './queues.ts';
import { SettingsRepository } from './settings.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let orders: OrderRepository;
let queues: QueueRepository;
let seeded: SeededCatalog;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  orders = new OrderRepository(test.db, new FakeClock(new Date('2026-11-04T10:00:00Z')));
  queues = new QueueRepository(test.db);
  seeded = await seedCatalog(test.db, storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError || error instanceof OrderRuleError) return error.code;
    throw error;
  }
  return undefined;
}

/** Writes an order row directly, past the repository's checks. */
async function insertOrder(target: { productId?: string; partId?: string }): Promise<string> {
  const { rows } = await sql<{ id: string }>`
    insert into orders (name, product_id, part_id, quantity, state)
    values ('Cat wands', ${target.productId ?? null}, ${target.partId ?? null}, 250, 'active')
    returning id`.execute(test.db);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('no order');
  return id;
}

describe('orders in the database', () => {
  it('the migration creates the queue Main', async () => {
    expect(await queues.list()).toMatchObject([
      { id: expect.any(String), name: 'Main', priority: 1 },
    ]);
  });

  it('an order targets a product or a part, never both', async () => {
    await expect(
      insertOrder({ productId: seeded.products.wand, partId: seeded.parts.handle }),
    ).rejects.toThrow(/orders_one_target/);
    await expect(insertOrder({})).rejects.toThrow(/orders_one_target/);
    const id = await insertOrder({ productId: seeded.products.wand });
    const order = await orders.get(id);
    expect(order).toMatchObject({
      name: 'Cat wands',
      target: { kind: 'product', productId: seeded.products.wand, kits: 250 },
      state: 'active',
      made: {},
    });
    expect((await orders.list({ state: 'active' })).map((o) => o.id)).toContain(id);
  });

  it('a rule keeps its materials, refuses an empty list, and has none in the filament mode', async () => {
    const id = await insertOrder({ partId: seeded.parts.mouse });
    const rule = (materials: string, mode: string, values: string) =>
      sql`insert into order_colour_rules (order_id, part_id, role_id, materials, mode, values, mixing)
        values (${id}, ${seeded.parts.mouse}, ${seeded.roles.body}, ${sql.raw(materials)}, ${mode}, ${sql.raw(values)}, false)`.execute(
        test.db,
      );
    await expect(rule(`'{}'`, 'any', `'{}'`)).rejects.toThrow(/materials/);
    await expect(rule(`'{PLA}'`, 'filament', `'{7}'`)).rejects.toThrow(/materials/);
    await rule(`'{PLA,PLA Matte}'`, 'named', `'{${seeded.colours.black}}'`);
    const order = await orders.get(id);
    expect(order?.parts).toEqual([
      {
        partId: seeded.parts.mouse,
        margin: null,
        rules: [
          {
            roleId: seeded.roles.body,
            materials: ['PLA', 'PLA Matte'],
            mode: 'named',
            values: [seeded.colours.black],
            mixing: false,
          },
        ],
      },
    ]);
  });

  it('a product with an order cannot be deleted', async () => {
    const products = new ProductRepository(test.db);
    expect(await codeOf(products.delete(seeded.products.wand))).toBe('in_use');
  });

  it('a role with an order rule cannot be removed', async () => {
    const parts = new PartRepository(test.db, storage.files);
    // The mouse's "ears" have no plate version that maps them in this order's test, but "body" has a rule.
    expect(await codeOf(parts.removeRole(seeded.parts.mouse, seeded.roles.body))).toBe('in_use');
  });

  it('an order’s setting values are refused for an order that does not exist', async () => {
    const settings = new SettingsRepository(test.db);
    const now = new Date('2026-11-04T10:00:00Z');
    await expect(
      settings.setOverrides(
        'order',
        '00000000-0000-4000-8000-000000000000',
        { colourMatchDeltaE: 7 } as never,
        now,
      ),
    ).rejects.toThrow(/No such order/);
    const id = await insertOrder({ partId: seeded.parts.handle });
    await settings.setOverrides('order', id, { colourMatchDeltaE: 7 } as never, now);
    expect(await settings.overrides('order', id)).toMatchObject({ colourMatchDeltaE: 7 });
  });

  it('an order needs each BOM part with its margin, and keeps the parts made per part', async () => {
    const order = await orders.create(
      {
        name: 'Cat wands',
        deadline: null,
        target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
        parts: [{ partId: seeded.parts.handle, margin: { kind: 'count', value: 2 }, rules: [] }],
      },
      null,
    );
    const handle = () => order.needs.find((need) => need.partId === seeded.parts.handle);
    expect(handle()).toEqual({
      partId: seeded.parts.handle,
      required: 10,
      margin: 2,
      made: 0,
      left: 12,
    });
    const changed = await orders.update(order.id, { made: { [seeded.parts.handle]: 5 } });
    expect(changed.made).toEqual({ [seeded.parts.handle]: 5 });
    expect(changed.needs.find((need) => need.partId === seeded.parts.handle)?.left).toBe(7);
    const cleared = await orders.update(order.id, { made: { [seeded.parts.handle]: 0 } });
    expect(cleared.made).toEqual({});
  });

  it('an order with every part made is done, and needs more again when its quantity grows', async () => {
    const order = await orders.create(
      {
        name: 'Laser mice',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.mouse, count: 4 },
        parts: [],
      },
      null,
    );
    expect((await orders.update(order.id, { made: { [seeded.parts.mouse]: 3 } })).state).toBe(
      'active',
    );
    expect((await orders.update(order.id, { made: { [seeded.parts.mouse]: 4 } })).state).toBe(
      'done',
    );
    expect((await orders.update(order.id, { quantity: 6 })).state).toBe('active');
  });

  it('a count for a part the order does not make is refused', async () => {
    const order = await orders.create(
      {
        name: 'Laser mice',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.mouse, count: 4 },
        parts: [],
      },
      null,
    );
    expect(await codeOf(orders.update(order.id, { made: { [seeded.parts.handle]: 1 } }))).toBe(
      'invalid_rule',
    );
  });

  it('pause, resume and cancel follow the order’s state', async () => {
    const order = await orders.create(
      {
        name: 'Scratching posts',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 3 },
        parts: [],
      },
      null,
    );
    expect((await orders.setPaused(order.id, true)).state).toBe('paused');
    expect(await codeOf(orders.setPaused(order.id, true))).toBe('not_active');
    expect((await orders.setPaused(order.id, false)).state).toBe('active');
    expect((await orders.cancel(order.id)).state).toBe('cancelled');
    expect(await codeOf(orders.cancel(order.id))).toBe('not_active');
  });
});
