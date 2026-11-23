import { type Kysely, sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../database.ts';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0079-view-permissions';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function one<T>(db: Kysely<Database>, query: ReturnType<typeof sql<T>>): Promise<T> {
  const { rows } = await query.execute(db);
  const row = rows[0];
  if (row === undefined) throw new Error('no row');
  return row;
}

/** A lot as the old schema kept it, with its movements adding up to `count`. */
async function oldLot(
  db: Kysely<Database>,
  lot: {
    partId: string;
    batchId: string | null;
    count: number;
    filaments: unknown;
    producedAt: string;
    origin?: string;
  },
): Promise<string> {
  const { id } = await one<{ id: string }>(
    db,
    sql`insert into stock_lots (part_id, batch_id, count, produced_at, filaments, origin_lot_id)
      values (${lot.partId}, ${lot.batchId}, ${lot.count}, ${lot.producedAt},
        ${JSON.stringify(lot.filaments)}::jsonb, ${lot.origin ?? null})
      returning id`,
  );
  await sql`insert into stock_movements (lot_id, delta, reason, created_at)
    values (${id}, ${lot.count + 1}, 'printed', ${lot.producedAt}),
      (${id}, -1, 'corrected', ${lot.producedAt})`.execute(db);
  return id;
}

describe('migration 0080-merge-stock-lots', () => {
  it('merges the lots of each part, filaments and holder, keeping every movement', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const handle = await one<{ id: string }>(
      db,
      sql`insert into parts (name) values ('Wand handle') returning id`,
    );
    const role = await one<{ id: string }>(
      db,
      sql`insert into part_roles (part_id, position) values (${handle.id}, 0) returning id`,
    );
    const queue = await one<{ id: string }>(
      db,
      sql`insert into queues (name) values ('Cat toys') returning id`,
    );
    const order = await one<{ id: string }>(
      db,
      sql`insert into orders (name, queue_id, priority, part_id, quantity, batch_size, state)
        values ('Wands', ${queue.id}, 1, ${handle.id}, 20, 10, 'active') returning id`,
    );
    const batch = await one<{ id: string }>(
      db,
      sql`insert into batches (order_id, number, quantity, state, opened_at)
        values (${order.id}, 2, 10, 'open', now()) returning id`,
    );
    const black = { [role.id]: { kind: 'filaments', filamentIds: ['f-black'] } };
    const first = await oldLot(db, {
      partId: handle.id,
      batchId: null,
      count: 1,
      filaments: black,
      producedAt: '2026-10-01T10:00:00Z',
    });
    await oldLot(db, {
      partId: handle.id,
      batchId: null,
      count: 2,
      filaments: black,
      producedAt: '2026-10-02T10:00:00Z',
    });
    await oldLot(db, {
      partId: handle.id,
      batchId: null,
      count: 0,
      filaments: black,
      producedAt: '2026-10-03T10:00:00Z',
    });
    await oldLot(db, {
      partId: handle.id,
      batchId: batch.id,
      count: 4,
      filaments: black,
      producedAt: '2026-10-04T10:00:00Z',
      origin: first,
    });
    await oldLot(db, {
      partId: handle.id,
      batchId: batch.id,
      count: 6,
      filaments: black,
      producedAt: '2026-10-05T10:00:00Z',
    });
    // The same mixed filaments in another order, and unknown written two ways.
    for (const [filaments, count] of [
      [{ [role.id]: { kind: 'filaments', filamentIds: ['f-grey', 'f-black'] } }, 1],
      [{ [role.id]: { kind: 'filaments', filamentIds: ['f-black', 'f-grey'] } }, 2],
      [{ [role.id]: { kind: 'unknown' } }, 3],
      [{}, 4],
    ] as const) {
      await oldLot(db, {
        partId: handle.id,
        batchId: null,
        count,
        filaments,
        producedAt: '2026-10-06T10:00:00Z',
      });
    }

    await migrateTo(db, '0080-merge-stock-lots');

    const { rows } = await sql<{ batch_id: string | null; count: number; filaments: unknown }>`
      select batch_id, count, filaments from stock_lots order by batch_id nulls first, count`.execute(
      db,
    );
    expect(rows).toEqual([
      { batch_id: null, count: 3, filaments: black },
      {
        batch_id: null,
        count: 3,
        filaments: { [role.id]: { kind: 'filaments', filamentIds: ['f-black', 'f-grey'] } },
      },
      { batch_id: null, count: 7, filaments: {} },
      { batch_id: batch.id, count: 10, filaments: black },
    ]);
    const { rows: wrong } = await sql<{ n: string }>`
      select count(*) as n from stock_lots l
      where l.count <> (select sum(delta) from stock_movements m where m.lot_id = l.id)`.execute(
      db,
    );
    expect(Number(wrong[0]?.n)).toBe(0);
    const { rows: moves } = await sql<{ n: string }>`
      select count(*) as n from stock_movements`.execute(db);
    expect(Number(moves[0]?.n)).toBe(18);
  });

  it('refuses a second lot of the same part, filaments and holder', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await migrateTo(db, '0080-merge-stock-lots');
    const handle = await one<{ id: string }>(
      db,
      sql`insert into parts (name) values ('Wand handle') returning id`,
    );
    const add = () =>
      sql`insert into stock_lots (part_id, batch_id, count, filaments)
        values (${handle.id}, null, 1, '{}'::jsonb)`.execute(db);
    await add();
    await expect(add()).rejects.toThrow(/stock_lots_key/);
  });
});
