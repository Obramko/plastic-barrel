import { BookRuleError, FakeClock, type LotFilament } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { ColourRepository } from './colours.ts';
import { OrderBookStore } from './order-book-store.ts';
import { OrderRepository } from './orders.ts';
import { PartRepository } from './parts.ts';
import { SettingsRepository } from './settings.ts';
import { StockRepository } from './stock.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  seedRun,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let stock: StockRepository;
let orders: OrderRepository;
let settings: SettingsRepository;
let seeded: SeededCatalog;
const clock = new FakeClock(new Date('2026-11-04T10:00:00Z'));
const actor = { userId: null };

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  const store = new OrderBookStore(test.db, { clock });
  stock = new StockRepository(test.db, store);
  orders = new OrderRepository(test.db, store);
  settings = new SettingsRepository(test.db);
  seeded = await seedCatalog(test.db, storage.files);
  for (const digit of [1, 2, 3, 4, 5, 6]) {
    await seedRun(
      test.db,
      `${digit}`.repeat(8) +
        `-${digit}${digit}${digit}${digit}-4${digit}${digit}${digit}-8${digit}${digit}${digit}-${`${digit}`.repeat(12)}`,
    );
  }
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof BookRuleError || error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
}

/** Every lot's count against the sum of its movements. */
async function sumsAgree(): Promise<boolean> {
  const { rows } = await sql<{ bad: string }>`
    select count(*) as bad from stock_lots l
    where l.count <> coalesce((select sum(delta) from stock_movements m where m.lot_id = l.id), 0)`.execute(
    test.db,
  );
  return Number(rows[0]?.bad) === 0;
}

const handleFilament = (filamentId: string): Record<string, LotFilament> => ({
  [seeded.roles.handle]: { kind: 'filaments', filamentIds: [filamentId] },
});

async function setStock(value: 'on' | 'off') {
  await settings.setFarm({ stockFeature: value }, clock.now());
}

describe('stock in the database', () => {
  it('good parts of a run that does not exist are refused', async () => {
    const work = stock.recordGoodParts(
      {
        runId: '99999999-9999-4999-8999-999999999999',
        lines: [{ orderId: null, batchId: null, partId: seeded.parts.handle, count: 1 }],
        filaments: {},
      },
      actor,
    );
    expect(await codeOf(work)).toBe('not_found');
  });

  it('every lot’s count equals the sum of its movements', async () => {
    const created = await orders.create(
      {
        name: 'Handles',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 4 },
        batchSize: 4,
        parts: [],
      },
      actor,
    );
    const batch = created.order.batches[0];
    expect(batch).toMatchObject({ number: 1, quantity: 4, state: 'open' });
    await stock.addLot(
      {
        partId: seeded.parts.handle,
        count: 2,
        filaments: handleFilament('7'),
        note: 'found in a drawer',
      },
      actor,
    );
    const held = await stock.lots({ batchId: batch?.id ?? '' });
    expect(held.reduce((sum, lot) => sum + lot.count, 0)).toBe(2);
    await stock.recordGoodParts(
      {
        runId: '11111111-1111-4111-8111-111111111111',
        lines: [
          {
            orderId: created.order.id,
            batchId: batch?.id ?? null,
            partId: seeded.parts.handle,
            count: 3,
          },
        ],
        filaments: { [seeded.parts.handle]: handleFilament('7') },
      },
      actor,
    );
    await stock.takeBack(
      { runId: '11111111-1111-4111-8111-111111111111', partId: seeded.parts.handle, count: 1 },
      actor,
    );
    const order = await orders.get(created.order.id);
    expect(order?.batches[0]?.state).toBe('complete');
    await orders.closeBatch(batch?.id ?? '', { [seeded.parts.handle]: 'stock' }, actor);
    expect((await orders.get(created.order.id))?.state).toBe('done');
    expect(await sumsAgree()).toBe(true);
  });

  it('two writers at once leave sums that agree', async () => {
    await stock.addLot(
      { partId: seeded.parts.clipB, count: 10, filaments: {}, note: 'spare clips' },
      actor,
    );
    const lot = (await stock.lots({ partId: seeded.parts.clipB, free: true }))[0];
    await Promise.all([
      stock.correctLot(lot?.id ?? '', -3, 'cat knocked them off', actor),
      stock.correctLot(lot?.id ?? '', 2, 'found two', actor),
      stock.recordGoodParts(
        {
          runId: '22222222-2222-4222-8222-222222222222',
          lines: [{ orderId: null, batchId: null, partId: seeded.parts.clipB, count: 4 }],
          filaments: {},
        },
        actor,
      ),
    ]);
    expect((await stock.summary()).find((s) => s.partId === seeded.parts.clipB)?.free).toBe(13);
    expect(await sumsAgree()).toBe(true);
  });

  it('a correction cannot take a lot below 0 and needs a note', async () => {
    const lot = (await stock.lots({ partId: seeded.parts.clipB, free: true }))[0];
    expect(await codeOf(stock.correctLot(lot?.id ?? '', -1000, 'gone', actor))).toBe('below_zero');
    expect(await codeOf(stock.correctLot(lot?.id ?? '', -1, '  ', actor))).toBe('note_required');
  });

  it('10 spare cat wands add 10 handles, 10 clip A and 10 clip B', async () => {
    const before = await stock.summary();
    await stock.addKits(seeded.products.wand, 10, null, 'ten spare wands', actor);
    const after = await stock.summary();
    for (const part of [seeded.parts.handle, seeded.parts.clipA, seeded.parts.clipB]) {
      const was = before.find((s) => s.partId === part)?.free ?? 0;
      expect((after.find((s) => s.partId === part)?.free ?? 0) - was).toBe(10);
    }
    const lots = await stock.lots({ partId: seeded.parts.clipA, free: true });
    expect(lots.filter((lot) => Object.keys(lot.filaments).length === 0)).toHaveLength(1);
  });

  it('prints, kits and hand entries of the same part, filaments and holder add up in one lot', async () => {
    const pom = await new PartRepository(test.db, storage.files).create('Pom-pom tail');
    const roleId = pom.roles[0]?.id ?? '';
    const red = { [roleId]: { kind: 'filaments' as const, filamentIds: ['5', '3'] } };
    await stock.addLot({ partId: pom.id, count: 2, filaments: red, note: 'from a drawer' }, actor);
    await stock.recordGoodParts(
      {
        runId: '55555555-5555-4555-8555-555555555555',
        lines: [{ orderId: null, batchId: null, partId: pom.id, count: 3 }],
        filaments: { [pom.id]: { [roleId]: { kind: 'filaments', filamentIds: ['3', '5'] } } },
      },
      actor,
    );
    await stock.addLot({ partId: pom.id, count: 1, filaments: {}, note: 'colour unknown' }, actor);
    await stock.addLot(
      { partId: pom.id, count: 1, filaments: { [roleId]: { kind: 'unknown' } }, note: 'another' },
      actor,
    );
    const lots = await stock.lots({ partId: pom.id });
    expect(lots.map((lot) => [lot.filaments, lot.count])).toEqual([
      [{ [roleId]: { kind: 'filaments', filamentIds: ['3', '5'] } }, 5],
      [{}, 2],
    ]);
    expect(await sumsAgree()).toBe(true);
  });

  it('a named colour named by a lot cannot be deleted, and a role named by a lot cannot be removed', async () => {
    await stock.addKits(seeded.products.mouse, 1, seeded.colours.grey, 'one grey mouse', actor);
    const colours = new ColourRepository(test.db);
    expect(await codeOf(colours.deleteNamed(seeded.colours.grey))).toBe('in_use');
    const parts = new PartRepository(test.db, storage.files);
    expect(await codeOf(parts.removeRole(seeded.parts.mouse, seeded.roles.ears))).toBe('in_use');
  });

  it('a reject on a split run takes the part from the order that came last', async () => {
    const make = (name: string, count: number) =>
      orders.create(
        {
          name,
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.clipA, count },
          batchSize: count,
          parts: [
            {
              partId: seeded.parts.clipA,
              margin: null,
              rules: [
                {
                  roleId: seeded.roles.clipA,
                  materials: ['PLA'],
                  mode: 'filament',
                  values: ['42'],
                  mixing: false,
                },
              ],
            },
          ],
        },
        actor,
      );
    const first = (await make('Clips for Luna', 2)).order;
    const second = (await make('Clips for Mittens', 4)).order;
    const runId = '33333333-3333-4333-8333-333333333333';
    await stock.recordGoodParts(
      {
        runId,
        lines: [
          {
            orderId: first.id,
            batchId: first.batches[0]?.id ?? null,
            partId: seeded.parts.clipA,
            count: 2,
          },
          {
            orderId: second.id,
            batchId: second.batches[0]?.id ?? null,
            partId: seeded.parts.clipA,
            count: 4,
          },
        ],
        filaments: {
          [seeded.parts.clipA]: {
            [seeded.roles.clipA]: { kind: 'filaments', filamentIds: ['42'] },
          },
        },
      },
      actor,
    );
    await stock.takeBack({ runId, partId: seeded.parts.clipA, count: 1 }, actor);
    const held = async (batchId: string | undefined) =>
      (await stock.lots({ batchId: batchId ?? '' })).reduce((sum, lot) => sum + lot.count, 0);
    expect(await held(first.batches[0]?.id)).toBe(2);
    expect(await held(second.batches[0]?.id)).toBe(3);
  });

  it('taking parts back from a run whose batch closed leaves boxed parts alone', async () => {
    const order = (
      await orders.create(
        {
          name: 'Bells',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.clipB, count: 2 },
          batchSize: 2,
          parts: [
            {
              partId: seeded.parts.clipB,
              margin: null,
              rules: [
                {
                  roleId: seeded.roles.clipB,
                  materials: null,
                  mode: 'filament',
                  values: ['99'],
                  mixing: false,
                },
              ],
            },
          ],
        },
        actor,
      )
    ).order;
    const runId = '44444444-4444-4444-8444-444444444444';
    await stock.recordGoodParts(
      {
        runId,
        lines: [
          {
            orderId: order.id,
            batchId: order.batches[0]?.id ?? null,
            partId: seeded.parts.clipB,
            count: 3,
          },
        ],
        filaments: {
          [seeded.parts.clipB]: {
            [seeded.roles.clipB]: { kind: 'filaments', filamentIds: ['99'] },
          },
        },
      },
      actor,
    );
    await orders.closeBatch(order.batches[0]?.id ?? '', { [seeded.parts.clipB]: 'stock' }, actor);
    const free = async () =>
      (await stock.summary()).find((s) => s.partId === seeded.parts.clipB)?.free ?? 0;
    const before = await free();
    const back = await stock.takeBack({ runId, partId: seeded.parts.clipB, count: 3 }, actor);
    expect(before - (await free())).toBe(1);
    expect(back.taken).toBe(1);
    expect(await sumsAgree()).toBe(true);
  });

  it('a deleted batch leaves its movements', async () => {
    const order = (
      await orders.create(
        {
          name: 'Shrinking',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.handle, count: 20 },
          batchSize: 10,
          parts: [],
        },
        actor,
      )
    ).order;
    await orders.update(order.id, { quantity: 5 }, actor);
    const after = await orders.get(order.id);
    expect(after?.batches.map((b) => b.quantity)).toEqual([5]);
    const moved = await stock.movements({ orderId: order.id, limit: 50 });
    expect(moved.every((m) => m.batchId !== undefined)).toBe(true);
    expect(await sumsAgree()).toBe(true);
  });

  it('a higher quantity grows the open batch up to the batch size', async () => {
    const order = (
      await orders.create(
        {
          name: 'Growing',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.handle, count: 5 },
          batchSize: 10,
          parts: [],
        },
        actor,
      )
    ).order;
    await orders.update(order.id, { quantity: 30 }, actor);
    const after = await orders.get(order.id);
    expect(after?.batches.map((b) => [b.number, b.quantity])).toEqual([[1, 10]]);
    expect(after?.batches[0]?.parts.map((p) => p.required)).toEqual([10]);
  });

  it('a deleted batch’s lots join the free lot of the same filaments', async () => {
    const bell = await new PartRepository(test.db, storage.files).create('Bell');
    await stock.addLot({ partId: bell.id, count: 15, filaments: {}, note: 'old bells' }, actor);
    const order = (
      await orders.create(
        {
          name: 'Bells for Biscuit',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: bell.id, count: 20 },
          batchSize: 10,
          parts: [],
        },
        actor,
      )
    ).order;
    expect((await orders.get(order.id))?.batches.map((b) => b.quantity)).toEqual([10, 10]);
    await orders.update(order.id, { quantity: 10 }, actor);
    const lots = await stock.lots({ partId: bell.id });
    expect(lots.map((lot) => [lot.batchId === null, lot.count])).toEqual([
      [true, 5],
      [false, 10],
    ]);
    expect(await sumsAgree()).toBe(true);
  });

  it('a batch number is never given twice, also after its batch was deleted', async () => {
    const pom = await new PartRepository(test.db, storage.files).create('Pom-pom');
    const order = (
      await orders.create(
        {
          name: 'Pom-poms',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: pom.id, count: 20 },
          batchSize: 10,
          parts: [],
        },
        actor,
      )
    ).order;
    await stock.addLot({ partId: pom.id, count: 10, filaments: {}, note: 'found a box' }, actor);
    const numbers = async () => (await orders.get(order.id))?.batches.map((b) => b.number);
    expect(await numbers()).toEqual([1, 2]);
    await orders.update(order.id, { quantity: 10 }, actor);
    expect(await numbers()).toEqual([1]);
    await orders.update(order.id, { quantity: 20 }, actor);
    expect(await numbers()).toEqual([1, 3]);
  });

  it('a tighter colour distance on an order releases the lots it now refuses', async () => {
    const store = new OrderBookStore(test.db, { clock });
    const filament = (id: string, colourHex: string) => ({
      id,
      name: `Cat PLA ${id}`,
      vendor: null,
      material: 'PLA',
      colourHex,
      multiColourHexes: null,
      multiColourKind: null,
    });
    store.useFilaments(async () => [filament('91', '#111111'), filament('92', '#1a1a1a')]);
    const own = new OrderRepository(test.db, store);
    const ownStock = new StockRepository(test.db, store);
    const yarn = await new PartRepository(test.db, storage.files).create('Yarn ball');
    const roleId = (yarn.roles[0] as { id: string }).id;
    const order = (
      await own.create(
        {
          name: 'Yarn balls',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: yarn.id, count: 10 },
          batchSize: 10,
          parts: [
            {
              partId: yarn.id,
              margin: null,
              rules: [
                { roleId, materials: ['PLA'], mode: 'hex', values: ['#111111'], mixing: false },
              ],
            },
          ],
        },
        actor,
      )
    ).order;
    await own.setSettings(order.id, { colourMatchDeltaE: 10 }, actor);
    for (const filamentId of ['91', '92']) {
      await ownStock.addLot(
        {
          partId: yarn.id,
          count: 2,
          filaments: { [roleId]: { kind: 'filaments', filamentIds: [filamentId] } },
          note: 'a box from the shelf',
        },
        actor,
      );
    }
    const free = async () => {
      const { rows } = await sql<{ free: string | null }>`
        select sum(count) as free from stock_lots where part_id = ${yarn.id} and batch_id is null`.execute(
        test.db,
      );
      return Number(rows[0]?.free ?? 0);
    };
    expect(await free()).toBe(0);
    await own.setSettings(order.id, { colourMatchDeltaE: 1 }, actor);
    expect(await free()).toBe(2);
    expect(await sumsAgree()).toBe(true);
  });

  it('with stock off a correction is refused stock_off and good parts are still recorded', async () => {
    await setStock('off');
    const lot = (await stock.lots({ free: true }))[0];
    expect(await codeOf(stock.correctLot(lot?.id ?? '', 1, 'one more', actor))).toBe('stock_off');
    expect(await codeOf(stock.addKits(seeded.products.wand, 1, null, 'kit', actor))).toBe(
      'stock_off',
    );
    const touched = await stock.recordGoodParts(
      {
        runId: '55555555-5555-4555-8555-555555555555',
        lines: [{ orderId: null, batchId: null, partId: seeded.parts.handle, count: 1 }],
        filaments: {},
      },
      actor,
    );
    expect(touched.partIds).toContain(seeded.parts.handle);
    await setStock('on');
  });

  it('stock off and on again', async () => {
    await setStock('off');
    await stock.recordGoodParts(
      {
        runId: '66666666-6666-4666-8666-666666666666',
        lines: [{ orderId: null, batchId: null, partId: seeded.parts.mouse, count: 3 }],
        filaments: {
          [seeded.parts.mouse]: {
            [seeded.roles.body]: { kind: 'unknown' },
            [seeded.roles.ears]: { kind: 'unknown' },
          },
        },
      },
      actor,
    );
    const mice = (
      await orders.create(
        {
          name: 'Mice',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.mouse, count: 5 },
          batchSize: 5,
          parts: [],
        },
        actor,
      )
    ).order;
    const held = async () =>
      (await stock.lots({ batchId: mice.batches[0]?.id ?? '' })).reduce((s, l) => s + l.count, 0);
    expect(await held()).toBe(0);
    await setStock('on');
    await orders.update(mice.id, {}, actor);
    expect(await held()).toBeGreaterThanOrEqual(3);
    expect(await sumsAgree()).toBe(true);
  });
});
