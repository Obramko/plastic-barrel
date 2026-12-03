import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0145-queue-shift-people';

let test: TestDatabase;
let handle: string;

async function one(query: ReturnType<typeof sql<{ id: string }>>): Promise<string> {
  return ((await query.execute(test.db)).rows[0]?.id ?? '') as string;
}

async function queue(name: string, position: number): Promise<string> {
  return one(sql<{ id: string }>`insert into queues (location_id, name, position, colour)
    select id, ${name}, ${position}, 'series-2' from locations where is_default returning id`);
}

async function order(name: string, quantity: number, made: number): Promise<string> {
  const id = await one(sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
    values (${name}, ${handle}, ${quantity}, 'active') returning id`);
  if (made > 0) {
    await sql`insert into order_made_parts (order_id, part_id, count)
      values (${id}, ${handle}, ${made})`.execute(test.db);
  }
  return id;
}

async function row(queueId: string, orderId: string | null, count: number): Promise<string> {
  const id = await one(sql<{
    id: string;
  }>`insert into queue_rows (queue_id, order_id, group_no, position)
    values (${queueId}, ${orderId}, 1, 1) returning id`);
  await sql`insert into queue_row_targets (row_id, part_id, count)
    values (${id}, ${handle}, ${count})`.execute(test.db);
  return id;
}

async function count(rowId: string): Promise<number | null> {
  const result = await sql<{ count: number | null }>`
    select count from queue_row_targets where row_id = ${rowId}`.execute(test.db);
  return result.rows[0]?.count ?? null;
}

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
  handle = await one(
    sql<{ id: string }>`insert into parts (name) values ('Wand handle') returning id`,
  );
});

afterEach(async () => {
  await test.drop();
});

describe('migration 0146', () => {
  it('rows of an order lose a count the order would reach first and keep a smaller one as a cap', async () => {
    const day = await queue('Day', 1);
    const night = await queue('Night', 2);
    const manual = await queue('Mornings', 3);
    // 40 handles put into Day and Night with 40 each, 22 made: the order needs 18.
    const wands = await order('Cat wands', 40, 22);
    const inDay = await row(day, wands, 40);
    const inNight = await row(night, wands, 40);
    // 100 handles split into Night 80 and Mornings 20, nothing made.
    const big = await order('Cat wands, big box', 100, 0);
    const bigNight = await row(night, big, 80);
    const bigMornings = await row(manual, big, 20);
    // A row outside orders keeps its count.
    const spare = await row(day, null, 12);

    await migrateToLatest(test.db);

    expect(await count(inDay)).toBeNull();
    expect(await count(inNight)).toBeNull();
    expect(await count(bigNight)).toBe(80);
    expect(await count(bigMornings)).toBe(20);
    expect(await count(spare)).toBe(12);
  });

  it('refuses a count of 0 and keeps null for a cap', async () => {
    const day = await queue('Day', 1);
    await migrateToLatest(test.db);
    const spare = await one(sql<{
      id: string;
    }>`insert into queue_rows (queue_id, group_no, position)
      values (${day}, 1, 1) returning id`);
    await expect(
      sql`insert into queue_row_targets (row_id, part_id, count) values (${spare}, ${handle}, 0)`.execute(
        test.db,
      ),
    ).rejects.toThrow();
  });
});
