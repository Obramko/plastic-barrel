import { type ColourRule, FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import type { RuleInput } from './colour-rule-rows.ts';
import { EffectRepository } from './effects.ts';
import { LocationRepository } from './locations.ts';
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
let seeded: SeededCatalog;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  orders = new OrderRepository(test.db, new FakeClock(new Date('2026-11-04T10:00:00Z')));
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
      sql`insert into order_colour_rules (order_id, part_id, role_id, materials, mode, values)
        values (${id}, ${seeded.parts.mouse}, ${seeded.roles.body}, ${sql.raw(materials)}, ${mode}, ${sql.raw(values)})`.execute(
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
            effects: null,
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
      printing: 0,
      left: 12,
    });
    const changed = await orders.update(order.id, { made: { [seeded.parts.handle]: 5 } });
    expect(changed.made).toEqual({ [seeded.parts.handle]: 5 });
    expect(changed.needs.find((need) => need.partId === seeded.parts.handle)?.left).toBe(7);
    const cleared = await orders.update(order.id, { made: { [seeded.parts.handle]: 0 } });
    expect(cleared.made).toEqual({});
  });

  it('counts the parts its rows made and print on top of the frozen count', async () => {
    const order = await orders.create(
      {
        name: 'Cat wands for the pet shop',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 20 },
        parts: [],
      },
      null,
    );
    await orders.update(order.id, { made: { [seeded.parts.handle]: 5 } });
    const run = async (
      state: string,
      outcome: string | null,
      count: number,
      rejects = {},
      credits = true,
    ) => {
      const made = await sql<{ id: string }>`insert into print_runs
          (printer_name, source, state, outcome, yields, rejects, created_at, version_id,
            credits_orders)
        values ('Mittens', 'manager', ${state}, ${outcome}, '{}', ${JSON.stringify(rejects)}, now(),
          (select id from plate_versions limit 1), ${credits})
        returning id`.execute(test.db);
      await sql`insert into print_run_allocations (run_id, position, order_id, part_id, count)
        values (${made.rows[0]?.id ?? ''}, 0, ${order.id}, ${seeded.parts.handle}, ${count})`.execute(
        test.db,
      );
    };
    // Runs printed for the order before the freeze: the frozen count holds their parts already.
    await run('ended', 'complete', 9, {}, false);
    await run('printing', null, 3, {}, false);
    await run('ended', 'complete', 10, { [seeded.parts.handle]: 1 });
    await run('printing', null, 4);
    await run('ended', 'cancelled', 10);
    const counted = await orders.get(order.id);
    expect(counted?.needs[0]).toMatchObject({ made: 14, printing: 4, left: 2 });

    // A correction names the whole count; the runs keep theirs.
    const corrected = await orders.update(order.id, { made: { [seeded.parts.handle]: 12 } });
    expect(corrected.needs[0]).toMatchObject({ made: 12, left: 4 });
    await run('ended', 'complete', 8);
    expect((await orders.get(order.id))?.needs[0]).toMatchObject({ made: 20, left: 0 });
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
    expect(await orders.setPaused(order.id, true)).toMatchObject({
      state: 'paused',
      pausedAt: new Date('2026-11-04T10:00:00Z'),
    });
    expect(await codeOf(orders.setPaused(order.id, true))).toBe('not_active');
    expect(await orders.setPaused(order.id, false)).toMatchObject({
      state: 'active',
      pausedAt: null,
    });
    expect((await orders.cancel(order.id)).state).toBe('cancelled');
    expect(await codeOf(orders.cancel(order.id))).toBe('not_active');
  });
});

describe('the dates of an order', () => {
  const DEC_28 = new Date('2026-12-28T10:00:00Z');
  const JAN_10 = new Date('2027-01-10T10:00:00Z');
  const JAN_31 = new Date('2027-01-31T10:00:00Z');
  const create = (earlier?: { deadline: Date; quantity: number }[]) =>
    orders.create(
      {
        name: 'Handles by dates',
        deadline: JAN_31,
        target: { kind: 'part', partId: seeded.parts.handle, count: 1000 },
        parts: [],
        ...(earlier === undefined ? {} : { earlier }),
      },
      null,
    );

  it('come back in time order whatever order they were sent in', async () => {
    const order = await create([
      { deadline: JAN_10, quantity: 300 },
      { deadline: DEC_28, quantity: 100 },
    ]);
    expect(order.earlier).toEqual([
      { deadline: DEC_28, quantity: 100 },
      { deadline: JAN_10, quantity: 300 },
    ]);
    expect(order.dates.map(({ deadline, quantity }) => [deadline, quantity])).toEqual([
      [DEC_28, 100],
      [JAN_10, 300],
      [JAN_31, 600],
    ]);
  });

  it('are one date without earlier ones', async () => {
    const order = await create();
    expect(order.earlier).toEqual([]);
    expect(order.dates).toHaveLength(1);
  });

  it('stay when a change leaves them out, and go with an empty list', async () => {
    const { id } = await create([{ deadline: DEC_28, quantity: 100 }]);
    expect((await orders.update(id, { name: 'Handles' })).earlier).toHaveLength(1);
    expect((await orders.update(id, { earlier: [] })).earlier).toEqual([]);
  });

  it('refuse a change they do not fit after, and nothing of it is stored', async () => {
    const { id } = await create([{ deadline: DEC_28, quantity: 100 }]);
    expect(await codeOf(orders.update(id, { name: 'Fewer', quantity: 100 }))).toBe(
      'dates_over_total',
    );
    expect(await codeOf(orders.update(id, { deadline: DEC_28 }))).toBe('dates_after_deadline');
    expect(await orders.get(id)).toMatchObject({
      name: 'Handles by dates',
      deadline: JAN_31,
      target: { count: 1000 },
      earlier: [{ deadline: DEC_28, quantity: 100 }],
    });
  });

  it('are judged together with the total sent beside them', async () => {
    const { id } = await create([{ deadline: DEC_28, quantity: 100 }]);
    const order = await orders.update(id, { quantity: 50, earlier: [] });
    expect(order.target).toMatchObject({ count: 50 });
  });

  it('are refused on a new order that breaks a rule', async () => {
    const twice = [
      { deadline: DEC_28, quantity: 1 },
      { deadline: DEC_28, quantity: 2 },
    ];
    expect(await codeOf(create(twice))).toBe('dates_repeat');
  });
});

describe('an order’s colour rules and its rows in queues', () => {
  const rule = (colourId: string, effects: string[] | null = null): ColourRule => ({
    roleId: seeded.roles.handle,
    materials: ['PLA'],
    mode: 'named',
    values: [colourId],
    effects,
  });
  const without = ({ effects: _effects, ...rest }: ColourRule): RuleInput => rest;
  const part = (rules: RuleInput[]) => [{ partId: seeded.parts.handle, margin: null, rules }];
  const matteWands = (rules: RuleInput[]) =>
    orders.create(
      {
        name: 'Matte cat wands',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 40 },
        parts: part(rules),
      },
      null,
    );
  const effect = async (name: string) =>
    (await new EffectRepository(test.db).list()).find((one) => one.builtin === name)?.id ?? '';
  const rulesOf = async (id: string) => (await orders.get(id))?.parts[0]?.rules;

  it('an order keeps the effects of its rules', async () => {
    const { black, pink } = seeded.colours;
    const [matte, glow] = [await effect('matte'), await effect('glow')];
    const order = await matteWands([rule(black, [matte, 'ordinary'])]);
    expect(await rulesOf(order.id)).toEqual([rule(black, [matte, 'ordinary'])]);
    await orders.update(order.id, { parts: part([rule(pink, [glow])]) });
    expect(await rulesOf(order.id)).toEqual([rule(pink, [glow])]);
    expect(await codeOf(matteWands([rule(black, [])]))).toBe('invalid_rule');
    expect(await codeOf(matteWands([rule(black, ['00000000-0000-4000-8000-000000000000'])]))).toBe(
      'unknown_effect',
    );
    expect(await codeOf(matteWands([rule(black, ['shiny'])]))).toBe('unknown_effect');
  });

  it('a change that leaves the effects out keeps them, and null takes them away', async () => {
    const { black, pink } = seeded.colours;
    const matte = await effect('matte');
    const order = await matteWands([rule(black, [matte])]);
    await orders.update(order.id, { parts: part([without(rule(pink))]) });
    expect(await rulesOf(order.id)).toEqual([rule(pink, [matte])]);
    await orders.update(order.id, { parts: part([rule(pink, null)]) });
    expect(await rulesOf(order.id)).toEqual([rule(pink, null)]);
    await orders.update(order.id, { parts: part([]) });
    await orders.update(order.id, { parts: part([without(rule(pink))]) });
    expect(await rulesOf(order.id)).toEqual([rule(pink, null)]);
    await orders.update(order.id, { parts: part([rule(pink, [matte])]) });
    const exact: RuleInput = {
      roleId: seeded.roles.handle,
      materials: null,
      mode: 'filament',
      values: ['7'],
    };
    await orders.update(order.id, { parts: part([exact]) });
    expect(await rulesOf(order.id)).toEqual([{ ...exact, effects: null }]);
    await orders.update(order.id, { parts: part([{ ...exact, effects: [matte] }]) });
    expect(await rulesOf(order.id)).toEqual([{ ...exact, effects: null }]);
  });

  it('a change of the effects alone reaches the rows that still copy the rules', async () => {
    const { black } = seeded.colours;
    const [matte, glow] = [await effect('matte'), await effect('glow')];
    const queues = new QueueRepository(test.db);
    const location = await new LocationRepository(test.db).default();
    const day = (await queues.list({ kind: 'location', id: location.id })).find(
      (queue) => queue.preset === 'day',
    );
    if (day === undefined) throw new Error('no Day');
    const order = await matteWands([rule(black, [matte])]);
    const row = (rules: ColourRule[]) => ({
      orderId: order.id,
      plateIds: [seeded.plates.handles],
      targets: { [seeded.parts.handle]: 20 },
      rules: { [seeded.parts.handle]: rules },
    });
    const copied = await queues.addRow(day.id, row([rule(black, [matte])]), { newAt: 1 });
    const own = await queues.addRow(day.id, row([rule(black, null)]), { newAt: 2 });
    await orders.update(order.id, { parts: part([rule(black, [glow])]) });
    expect((await queues.row(copied.id)).rules).toEqual({
      [seeded.parts.handle]: [rule(black, [glow])],
    });
    expect((await queues.row(own.id)).rules).toEqual({
      [seeded.parts.handle]: [rule(black, null)],
    });
  });

  it('a change of the order’s rules reaches the rows that still copy them; a row changed by hand keeps its own', async () => {
    const queues = new QueueRepository(test.db);
    const location = await new LocationRepository(test.db).default();
    const day = (await queues.list({ kind: 'location', id: location.id })).find(
      (queue) => queue.preset === 'day',
    );
    if (day === undefined) throw new Error('no Day');
    const order = await orders.create(
      {
        name: 'Black cat wands',
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 40 },
        parts: [{ partId: seeded.parts.handle, margin: null, rules: [rule(seeded.colours.black)] }],
      },
      null,
    );
    const row = (rules: ColourRule[]) => ({
      orderId: order.id,
      plateIds: [seeded.plates.handles],
      targets: { [seeded.parts.handle]: 20 },
      rules: { [seeded.parts.handle]: rules },
    });
    const copied = await queues.addRow(day.id, row([rule(seeded.colours.black)]), { newAt: 1 });
    const own = await queues.addRow(day.id, row([rule(seeded.colours.grey)]), { newAt: 2 });

    await orders.update(order.id, {
      parts: [{ partId: seeded.parts.handle, margin: null, rules: [rule(seeded.colours.pink)] }],
    });

    const rows = new Map((await queues.get(day.id)).rows.map((one) => [one.id, one.rules]));
    expect(rows.get(copied.id)).toEqual({ [seeded.parts.handle]: [rule(seeded.colours.pink)] });
    expect(rows.get(own.id)).toEqual({ [seeded.parts.handle]: [rule(seeded.colours.grey)] });
  });
});
