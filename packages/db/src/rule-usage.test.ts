import {
  type ColourRule,
  effectName,
  FakeClock,
  QueueRuleError,
  type SpoolmanFilament,
} from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { ColourRepository } from './colours.ts';
import { EffectRepository } from './effects.ts';
import { LocationRepository } from './locations.ts';
import { OrderRepository, OrderRuleError } from './orders.ts';
import { QueueRepository } from './queues.ts';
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
let seeded: SeededCatalog;
let colours: ColourRepository;
let effects: EffectRepository;
let orders: OrderRepository;
let queues: QueueRepository;

const ORANGE: SpoolmanFilament = {
  id: '7',
  name: 'Tabby Glow Orange',
  vendor: 'Purr',
  material: 'PLA',
  colourHex: '#ff8800',
  multiColourHexes: null,
  multiColourKind: null,
};
const FILAMENTS = new Map([['7', ORANGE]]);

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  seeded = await seedCatalog(test.db, storage.files);
  colours = new ColourRepository(test.db);
  effects = new EffectRepository(test.db);
  orders = new OrderRepository(test.db, new FakeClock(new Date('2026-12-22T12:00:00Z')));
  queues = new QueueRepository(test.db);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

/** An effect and a colour of its own for each test, with filament 7 in both. */
let glow: string;
let orange: string;
let made = 0;
beforeEach(async () => {
  await sql`delete from queue_rows`.execute(test.db);
  made += 1;
  glow = (await effects.create({ name: `Firefly ${made}`, otherNames: [`shine ${made}`] })).id;
  orange = (await colours.createNamed({ name: `Orange ${made}`, hex: '#ff8800' })).id;
  await effects.mark('7', glow, FILAMENTS);
  await colours.linkFilament('7', orange, FILAMENTS);
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (
      error instanceof CatalogRuleError ||
      error instanceof OrderRuleError ||
      error instanceof QueueRuleError
    )
      return error.code;
    throw error;
  }
  return undefined;
}

const rule = (): ColourRule => ({
  roleId: seeded.roles.handle,
  materials: null,
  mode: 'named',
  values: [orange],
  effects: [glow],
});

const parts = (rules: ColourRule[] = [rule()]) => [
  { partId: seeded.parts.handle, margin: null, rules },
];

const order = (rules?: ColourRule[]) =>
  orders.create(
    {
      name: 'Glowing wands',
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 4 },
      parts: parts(rules),
    },
    null,
  );

const finish = (id: string) => orders.update(id, { made: { [seeded.parts.handle]: 4 } });

async function day(): Promise<{ id: string }> {
  const location = await new LocationRepository(test.db).default();
  const list = await queues.list({ kind: 'location', id: location.id });
  const found = list.find((queue) => queue.preset === 'day');
  if (found === undefined) throw new Error('no Day');
  return found;
}

const row = (rules: ColourRule[] = [rule()], orderId: string | null = null) => ({
  orderId,
  plateIds: [seeded.plates.handles],
  targets: { [seeded.parts.handle]: 4 },
  rules: { [seeded.parts.handle]: rules },
});

/** A finished print of a row outside orders that made `count` handles. */
async function rowMade(rowId: string, count: number): Promise<void> {
  const versionId = (
    await test.db
      .selectFrom('plate_versions')
      .select('id')
      .where('plate_id', '=', seeded.plates.handles)
      .executeTakeFirstOrThrow()
  ).id;
  const run = await test.db
    .insertInto('print_runs')
    .values({
      printer_id: null,
      printer_name: 'Ginger',
      version_id: versionId,
      source: 'manager',
      started_by: null,
      started_via: null,
      path: null,
      state: 'ended',
      created_at: new Date('2026-12-22T11:00:00Z'),
      outcome: 'complete',
      yields: JSON.stringify({ [seeded.parts.handle]: count }),
      row_id: rowId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await test.db
    .insertInto('print_run_allocations')
    .values({ run_id: run.id, position: 0, part_id: seeded.parts.handle, order_id: null, count })
    .execute();
}

const living = async () => ({
  effect: (await effects.list()).some((one) => one.id === glow),
  colour: (await colours.listNamed()).some((one) => one.id === orange),
});

describe('deleting an effect and a colour that colour rules name', () => {
  it.each(['active', 'paused'])('an order that is %s keeps both', async (state) => {
    const { id } = await order();
    if (state === 'paused') await orders.setPaused(id, true);
    const usage = { order: { id, name: 'Glowing wands' }, queue: null };
    await expect(effects.delete(glow)).rejects.toMatchObject({ code: 'in_use', usage });
    await expect(colours.deleteNamed(orange)).rejects.toMatchObject({ code: 'in_use', usage });
    expect(await living()).toEqual({ effect: true, colour: true });
  });

  it.each(['done', 'cancelled'])('an order that is %s keeps neither', async (state) => {
    const { id } = await order();
    if (state === 'done') await finish(id);
    else await orders.cancel(id);
    expect((await orders.get(id))?.state).toBe(state);
    await effects.delete(glow);
    await colours.deleteNamed(orange);
    expect(await living()).toEqual({ effect: false, colour: false });
    expect((await effects.marks()).has('7')).toBe(false);
    expect((await colours.namedFilaments()).has(orange)).toBe(false);
    // The order still says what it asked for, and the names are there to show it.
    expect((await orders.get(id))?.parts[0]?.rules).toEqual([rule()]);
    expect((await effects.list({ deleted: true })).find((one) => one.id === glow)).toMatchObject({
      name: `Firefly ${made}`,
      deleted: true,
      filamentIds: [],
    });
    expect(
      (await colours.listNamed({ deleted: true })).find((one) => one.id === orange),
    ).toMatchObject({ name: `Orange ${made}`, deleted: true, filamentIds: [] });
  });

  it('a row outside orders keeps both until it has made its parts', async () => {
    const queue = await day();
    const { id } = await queues.addRow(queue.id, row(), { newAt: 1 });
    const usage = { order: null, queue: { id: queue.id, name: null, preset: 'day' } };
    await expect(effects.delete(glow)).rejects.toMatchObject({ code: 'in_use', usage });
    await expect(colours.deleteNamed(orange)).rejects.toMatchObject({ code: 'in_use', usage });
    await rowMade(id, 4);
    expect((await queues.row(id)).done).toBe(true);
    await effects.delete(glow);
    await colours.deleteNamed(orange);
    expect(await living()).toEqual({ effect: false, colour: false });
  });

  it('a row of an order that has rules of its own names the order', async () => {
    const { id } = await order([]);
    await queues.addRow((await day()).id, row([rule()], id), { newAt: 1 });
    const usage = { order: { id, name: 'Glowing wands' }, queue: null };
    await expect(effects.delete(glow)).rejects.toMatchObject({ code: 'in_use', usage });
    await expect(colours.deleteNamed(orange)).rejects.toMatchObject({ code: 'in_use', usage });
    await finish(id);
    await effects.delete(glow);
    await colours.deleteNamed(orange);
  });
});

describe('a deleted effect or colour', () => {
  beforeEach(async () => {
    await sql`delete from order_colour_rules`.execute(test.db);
  });

  it('takes no filament, no change and no second deletion', async () => {
    await effects.delete(glow);
    await colours.deleteNamed(orange);
    expect(await codeOf(effects.delete(glow))).toBe('not_found');
    expect(await codeOf(effects.change(glow, { name: 'Fur' }))).toBe('not_found');
    expect(await codeOf(effects.mark('7', glow, FILAMENTS))).toBe('not_found');
    expect(await codeOf(colours.deleteNamed(orange))).toBe('not_found');
    expect(await codeOf(colours.renameNamed(orange, { name: 'Fur' }))).toBe('not_found');
    expect(await codeOf(colours.linkFilament('7', orange, FILAMENTS))).toBe('not_found');
    expect(await codeOf(colours.unlinkFilament('7', orange))).toBe('not_found');
  });

  it('gives its words free, and one added with its name brings it back', async () => {
    await effects.delete(glow);
    await colours.deleteNamed(orange);
    const other = await effects.create({ name: `Shine ${made}` });
    expect(other.id).not.toBe(glow);
    const effect = await effects.create({ name: `firefly ${made}`, otherNames: ['ember'] });
    expect(effect).toMatchObject({
      id: glow,
      name: `firefly ${made}`,
      otherNames: ['ember'],
      filamentIds: [],
    });
    const colour = await colours.createNamed({ name: `ORANGE ${made}`, hex: '#ee7700' });
    expect(colour).toMatchObject({
      id: orange,
      name: `ORANGE ${made}`,
      hex: '#ee7700',
      otherNames: [],
      filamentIds: [],
    });
    expect(await living()).toEqual({ effect: true, colour: true });
    await effects.change(other.id, { name: `Spare ${made}`, otherNames: [] });
    await effects.change(glow, { name: `Ember ${made}`, otherNames: [] });
  });

  it('another one may take its name by a rename, and both can go', async () => {
    await colours.deleteNamed(orange);
    const spare = await colours.createNamed({ name: `Spare ${made}`, hex: null });
    await colours.renameNamed(spare.id, { name: `Orange ${made}` });
    await colours.deleteNamed(spare.id);
    expect((await colours.createNamed({ name: `Orange ${made}`, hex: null })).id).toBe(spare.id);
  });

  it('a built-in effect comes back under its own name in every language', async () => {
    const wood = (await effects.list()).find((one) => one.builtin === 'wood');
    if (wood === undefined) throw new Error('no wood');
    await effects.delete(wood.id);
    const back = await effects.create({ name: effectName(wood, 'uk') });
    expect(back).toMatchObject({ id: wood.id, builtin: 'wood', name: null });
  });

  it('no new rule can name it; an order or a row that names it already can be saved', async () => {
    const queue = await day();
    const { id } = await order();
    const stored = await queues.addRow(queue.id, row(), { newAt: 1 });
    await finish(id);
    await rowMade(stored.id, 4);
    await effects.delete(glow);
    await colours.deleteNamed(orange);

    expect(await codeOf(order())).toBe('unknown_effect');
    expect(await codeOf(order([{ ...rule(), effects: null }]))).toBe('unknown_colour');
    expect(await codeOf(queues.addRow(queue.id, row(), { newAt: 1 }))).toBe('unknown_effect');
    expect(
      await codeOf(queues.addRow(queue.id, row([{ ...rule(), effects: null }]), { newAt: 1 })),
    ).toBe('unknown_colour');

    // The order needs one more, so it is in work again, and its rule stays as it was.
    const reopened = await orders.update(id, {
      made: { [seeded.parts.handle]: 3 },
      parts: parts(),
    });
    expect(reopened.state).toBe('active');
    expect(reopened.parts[0]?.rules).toEqual([rule()]);
    const again = await queues.updateRow(stored.id, {
      targets: { [seeded.parts.handle]: 9 },
      rules: { [seeded.parts.handle]: [rule()] },
    });
    expect(again.done).toBe(false);
    const { split } = await queues.splitRow(stored.id, { [seeded.parts.handle]: 2 }, queue.id);
    expect(split.rules[seeded.parts.handle]).toEqual([rule()]);
  });
});
