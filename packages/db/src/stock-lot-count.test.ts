import { BookRuleError, FakeClock, type LotFilament } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrderBookStore } from './order-book-store.ts';
import { OrderRepository } from './orders.ts';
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
let seeded: SeededCatalog;
const clock = new FakeClock(new Date('2026-11-17T14:00:00Z'));
const actor = { userId: null };

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  const store = new OrderBookStore(test.db, { clock });
  stock = new StockRepository(test.db, store);
  orders = new OrderRepository(test.db, store);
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

const named = (roleId: string, namedColourId: string): Record<string, LotFilament> => ({
  [roleId]: { kind: 'named', namedColourId },
});

/** Opens an order for `count` of a part in one batch and gives the batch's id. */
async function batchFor(name: string, partId: string, count: number): Promise<string> {
  const created = await orders.create(
    {
      name,
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId, count },
      batchSize: count,
      parts: [],
    },
    actor,
  );
  const id = created.order.batches[0]?.id;
  if (id === undefined) throw new Error('The order opened no batch');
  return id;
}

const lotsOf = async (partId: string) =>
  (await stock.lots({ partId })).map((lot) => [lot.batchId, lot.filaments, lot.count]);

describe('setting the free parts and each batch of a part to what a person counted', () => {
  it('free set to 7 with 12 held by a batch makes 7 free and leaves the 12 held', async () => {
    const black = named(seeded.roles.handle, seeded.colours.black);
    const batch = await batchFor('Wands for the cat café', seeded.parts.handle, 12);
    await stock.addLot({ partId: seeded.parts.handle, count: 15, filaments: black }, actor);
    expect(await lotsOf(seeded.parts.handle)).toEqual([
      [null, black, 3],
      [batch, black, 12],
    ]);

    await stock.setCount(
      seeded.parts.handle,
      { lots: [{ batchId: null, filaments: black, count: 7 }] },
      actor,
    );

    expect(await lotsOf(seeded.parts.handle)).toEqual([
      [null, black, 7],
      [batch, black, 12],
    ]);
    const [movement] = await stock.movements({ partId: seeded.parts.handle, limit: 1 });
    expect(movement).toMatchObject({
      batchId: null,
      delta: 4,
      reason: 'corrected',
      counted: { from: 3, to: 7, scope: 'lot' },
    });
  });

  it("a batch's own count changes only that batch's parts", async () => {
    const black = named(seeded.roles.handle, seeded.colours.black);
    const [, held] = await stock.lots({ partId: seeded.parts.handle });
    const batch = held?.batchId ?? null;
    await stock.setCount(
      seeded.parts.handle,
      {
        lots: [
          { batchId: null, filaments: black, count: 7 },
          { batchId: batch, filaments: black, count: 14 },
        ],
        note: 'two more in the box',
      },
      actor,
    );
    expect(await lotsOf(seeded.parts.handle)).toEqual([
      [null, black, 7],
      [batch, black, 14],
    ]);
    const [movement] = await stock.movements({ partId: seeded.parts.handle, limit: 1 });
    expect(movement).toMatchObject({
      batchId: batch,
      delta: 2,
      note: 'two more in the box',
      counted: { from: 12, to: 14, scope: 'lot' },
    });
  });

  it('a part with no free lot and parts held by a batch gets a free lot of the colour given', async () => {
    const pink = named(seeded.roles.clipA, seeded.colours.pink);
    const batch = await batchFor('Clips for the scratching post', seeded.parts.clipA, 5);
    await stock.addLot({ partId: seeded.parts.clipA, count: 5, filaments: pink }, actor);
    expect(await lotsOf(seeded.parts.clipA)).toEqual([[batch, pink, 5]]);

    await stock.setCount(
      seeded.parts.clipA,
      { lots: [{ batchId: null, filaments: pink, count: 2 }] },
      actor,
    );

    expect(await lotsOf(seeded.parts.clipA)).toEqual([
      [null, pink, 2],
      [batch, pink, 5],
    ]);
    const [movement] = await stock.movements({ partId: seeded.parts.clipA, limit: 1 });
    expect(movement).toMatchObject({ delta: 2, counted: { from: 0, to: 2, scope: 'lot' } });
  });

  it('free parts of one colour leave the other colours alone, and fewer come out of free stock', async () => {
    const pink = named(seeded.roles.clipB, seeded.colours.pink);
    const grey = named(seeded.roles.clipB, seeded.colours.grey);
    await stock.addLot({ partId: seeded.parts.clipB, count: 3, filaments: pink }, actor);
    await stock.addLot({ partId: seeded.parts.clipB, count: 6, filaments: grey }, actor);

    await stock.setCount(
      seeded.parts.clipB,
      { lots: [{ batchId: null, filaments: grey, count: 4 }] },
      actor,
    );

    expect((await lotsOf(seeded.parts.clipB)).map(([, f, count]) => [f, count])).toEqual([
      [grey, 4],
      [pink, 3],
    ]);
    const [movement] = await stock.movements({ partId: seeded.parts.clipB, limit: 1 });
    expect(movement).toMatchObject({ delta: -2, counted: { from: 6, to: 4, scope: 'lot' } });
  });

  it('the same count moves nothing and writes no history', async () => {
    const pink = named(seeded.roles.clipB, seeded.colours.pink);
    const before = await stock.movements({ partId: seeded.parts.clipB, limit: 10 });
    await stock.setCount(
      seeded.parts.clipB,
      { lots: [{ batchId: null, filaments: pink, count: 3 }] },
      actor,
    );
    expect(await stock.movements({ partId: seeded.parts.clipB, limit: 10 })).toEqual(before);
  });

  it('a count of the whole part is still told apart in the history', async () => {
    await stock.setCount(seeded.parts.mouse, { count: 2 }, actor);
    const [movement] = await stock.movements({ partId: seeded.parts.mouse, limit: 1 });
    expect(movement).toMatchObject({ counted: { from: 0, to: 2, scope: 'part' } });
  });

  it('an unknown batch, the same lot twice and a count below 0 are refused', async () => {
    const pink = named(seeded.roles.clipB, seeded.colours.pink);
    const lots = (lots: Array<{ batchId: string | null; count: number }>) =>
      stock.setCount(
        seeded.parts.clipB,
        { lots: lots.map((lot) => ({ ...lot, filaments: pink })) },
        actor,
      );
    expect(
      await codeOf(lots([{ batchId: '99999999-9999-4999-8999-999999999999', count: 1 }])),
    ).toBe('batch_not_found');
    expect(
      await codeOf(
        lots([
          { batchId: null, count: 1 },
          { batchId: null, count: 2 },
        ]),
      ),
    ).toBe('duplicate_colour');
    expect(await codeOf(lots([{ batchId: null, count: -1 }]))).toBe('below_zero');
  });

  it('says before saving which batch boxes take free parts, and saving does the same', async () => {
    const mouse = seeded.parts.mouse;
    const batch = await batchFor('Laser mice for the cat show', mouse, 5);
    // The two mice counted above are free, so the new batch took them.
    expect(await lotsOf(mouse)).toEqual([[batch, {}, 2]]);
    const lines = [{ batchId: null, filaments: {}, count: 7 }];

    const takes = await stock.previewLotCounts(mouse, lines);

    expect(takes).toEqual([
      { batchId: batch, orderId: expect.any(String), batchNumber: 1, filaments: {}, count: 3 },
    ]);
    expect(await lotsOf(mouse)).toEqual([[batch, {}, 2]]);
    await stock.setCount(mouse, { lots: lines }, actor);
    expect(await lotsOf(mouse)).toEqual([
      [null, {}, 4],
      [batch, {}, 5],
    ]);
  });

  it('a closed batch takes no count', async () => {
    const pink = named(seeded.roles.clipA, seeded.colours.pink);
    const held = (await stock.lots({ partId: seeded.parts.clipA })).find(
      (lot) => lot.batchId !== null,
    );
    const batch = held?.batchId ?? '';
    await orders.closeBatch(batch, {}, actor);
    expect(
      await codeOf(
        stock.setCount(
          seeded.parts.clipA,
          { lots: [{ batchId: batch, filaments: pink, count: 3 }] },
          actor,
        ),
      ),
    ).toBe('closed');
  });
});
