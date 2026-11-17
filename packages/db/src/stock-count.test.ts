import { BookRuleError, FakeClock, type LotFilament } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrderBookStore } from './order-book-store.ts';
import { OrderRepository } from './orders.ts';
import { SettingsRepository } from './settings.ts';
import { StockRepository } from './stock.ts';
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
let stock: StockRepository;
let orders: OrderRepository;
let settings: SettingsRepository;
let seeded: SeededCatalog;
const clock = new FakeClock(new Date('2026-11-17T10:00:00Z'));
const actor = { userId: null };

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  const store = new OrderBookStore(test.db, { clock });
  stock = new StockRepository(test.db, store);
  orders = new OrderRepository(test.db, store);
  settings = new SettingsRepository(test.db);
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
    if (error instanceof BookRuleError) return error.code;
    throw error;
  }
  return undefined;
}

const totals = async (partId: string) =>
  (await stock.summary()).find((row) => row.partId === partId) ?? { free: 0, reserved: 0 };

const named = (roleId: string, namedColourId: string): Record<string, LotFilament> => ({
  [roleId]: { kind: 'named', namedColourId },
});

describe('setting a part to the count a person made', () => {
  it('a part with no stock at all goes up with no note, as free parts of an unknown colour', async () => {
    await stock.setCount(seeded.parts.mouse, { count: 7 }, actor);
    expect(await totals(seeded.parts.mouse)).toMatchObject({ free: 7, reserved: 0 });
    const lots = await stock.lots({ partId: seeded.parts.mouse });
    expect(lots).toMatchObject([{ batchId: null, count: 7, filaments: {} }]);
    const [movement] = await stock.movements({ partId: seeded.parts.mouse, limit: 10 });
    expect(movement).toMatchObject({
      delta: 7,
      reason: 'corrected',
      note: '',
      counted: { from: 0, to: 7 },
    });
  });

  it('counted down below the free count, only free stock loses parts', async () => {
    await stock.setCount(seeded.parts.mouse, { count: 4, note: 'two went to the cat' }, actor);
    expect(await totals(seeded.parts.mouse)).toMatchObject({ free: 4, reserved: 0 });
    const [movement] = await stock.movements({ partId: seeded.parts.mouse, limit: 10 });
    expect(movement).toMatchObject({
      delta: -3,
      note: 'two went to the cat',
      counted: { from: 7, to: 4 },
    });
  });

  it('counted up, the parts take the one colour the part has on hand', async () => {
    await stock.addLot(
      {
        partId: seeded.parts.clipB,
        count: 2,
        filaments: named(seeded.roles.clipB, seeded.colours.grey),
        note: '',
      },
      actor,
    );
    await stock.setCount(seeded.parts.clipB, { count: 5 }, actor);
    expect(await stock.lots({ partId: seeded.parts.clipB })).toMatchObject([
      { batchId: null, count: 5, filaments: named(seeded.roles.clipB, seeded.colours.grey) },
    ]);
  });

  it('a count per colour leaves the other colours alone', async () => {
    const pink = named(seeded.roles.clipA, seeded.colours.pink);
    const grey = named(seeded.roles.clipA, seeded.colours.grey);
    await stock.addLot({ partId: seeded.parts.clipA, count: 3, filaments: pink, note: '' }, actor);
    await stock.addLot({ partId: seeded.parts.clipA, count: 2, filaments: grey, note: '' }, actor);
    await stock.setCount(seeded.parts.clipA, { colours: [{ filaments: pink, count: 5 }] }, actor);
    const lots = await stock.lots({ partId: seeded.parts.clipA });
    expect(lots.map((lot) => [lot.filaments, lot.count])).toEqual([
      [pink, 5],
      [grey, 2],
    ]);
    const [movement] = await stock.movements({ partId: seeded.parts.clipA, limit: 10 });
    expect(movement).toMatchObject({ delta: 2, counted: { from: 5, to: 7 } });
    expect(
      await codeOf(
        stock.setCount(
          seeded.parts.clipA,
          {
            colours: [
              { filaments: pink, count: 1 },
              { filaments: pink, count: 2 },
            ],
          },
          actor,
        ),
      ),
    ).toBe('duplicate_colour');
  });

  it('counted down past free stock, the newest batch gives its parts first', async () => {
    const batchOf = async (name: string) => {
      const created = await orders.create(
        {
          name,
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: seeded.parts.handle, count: 2 },
          batchSize: 2,
          parts: [],
        },
        actor,
      );
      return created.order.batches[0]?.id;
    };
    const older = await batchOf('Handles for the shop');
    clock.advance(60_000);
    const newer = await batchOf('Handles for the fair');
    await stock.setCount(seeded.parts.handle, { count: 7 }, actor);
    expect(await totals(seeded.parts.handle)).toMatchObject({ free: 3, reserved: 4 });
    await stock.setCount(seeded.parts.handle, { count: 2 }, actor);
    const lots = await stock.lots({ partId: seeded.parts.handle });
    expect(lots.map((lot) => [lot.batchId, lot.count])).toEqual([[older, 2]]);
    expect(newer).toBeDefined();
    const movements = await stock.movements({ partId: seeded.parts.handle, limit: 2 });
    expect(movements.map((movement) => [movement.batchId, movement.delta])).toEqual([
      [newer, -2],
      [null, -3],
    ]);
  });

  it('a count below 0, an unknown part and stock switched off are refused', async () => {
    expect(await codeOf(stock.setCount(seeded.parts.mouse, { count: -1 }, actor))).toBe(
      'below_zero',
    );
    expect(
      await codeOf(stock.setCount('99999999-9999-4999-8999-999999999999', { count: 1 }, actor)),
    ).toBe('not_found');
    await settings.setFarm({ stockFeature: 'off' }, clock.now());
    expect(await codeOf(stock.setCount(seeded.parts.mouse, { count: 1 }, actor))).toBe('stock_off');
    await settings.setFarm({ stockFeature: 'on' }, clock.now());
  });

  it('a correction of one lot and kits need no note', async () => {
    const [lot] = await stock.lots({ partId: seeded.parts.mouse });
    await stock.correctLot(lot?.id ?? '', -1, '', actor);
    await stock.addKits(seeded.products.mouse, 1, null, '', actor);
    expect(await totals(seeded.parts.mouse)).toMatchObject({ free: 4 });
  });
});
