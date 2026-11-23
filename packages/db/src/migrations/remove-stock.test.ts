import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0124-remove-old-scheduler';
const TABLES = ['batch_parts', 'batches', 'stock_lots', 'stock_movements'];

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

type Db = TestDatabase['db'];

async function one(db: Db, query: ReturnType<typeof sql<{ id: string }>>): Promise<string> {
  const id = (await query.execute(db)).rows[0]?.id;
  if (id === undefined) throw new Error('Nothing inserted');
  return id;
}

async function columns(db: Db, table: string): Promise<string[]> {
  const found = await sql<{ name: string }>`select column_name as name
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}`.execute(db);
  return found.rows.map((row) => row.name).sort();
}

async function tables(db: Db): Promise<string[]> {
  const found = await sql<{ name: string }>`select table_name as name
    from information_schema.tables
    where table_schema = 'public' and table_name = any(${TABLES})
    order by table_name`.execute(db);
  return found.rows.map((row) => row.name);
}

/**
 * The farm of the test: an order of 10 cat wand kits (2 feather clips per kit with a 10 % margin, a
 * handle with a margin of 1) in two batches, and an order of 5 laser mice without margin in one.
 */
async function farm(db: Db) {
  const queue = await one(db, sql`select id from queues order by priority limit 1`);
  const clip = await one(db, sql`insert into parts (name) values ('Feather clip') returning id`);
  const handle = await one(db, sql`insert into parts (name) values ('Wand handle') returning id`);
  const mouse = await one(db, sql`insert into parts (name) values ('Laser mouse') returning id`);
  const wand = await one(db, sql`insert into products (name) values ('Cat wand') returning id`);
  await sql`insert into bom_lines (product_id, part_id, quantity, margin_kind, margin_value)
    values (${wand}, ${clip}, 2, 'percent', 10), (${wand}, ${handle}, 1, null, null)`.execute(db);
  const wands = await one(
    db,
    sql`insert into orders (name, queue_id, priority, product_id, quantity, batch_size, state)
      values ('Cat wands', ${queue}, 1, ${wand}, 10, 5, 'active') returning id`,
  );
  await sql`insert into order_parts (order_id, part_id, margin_kind, margin_value)
    values (${wands}, ${handle}, 'count', 1)`.execute(db);
  const mice = await one(
    db,
    sql`insert into orders (name, queue_id, priority, part_id, quantity, batch_size, state)
      values ('Laser mice', ${queue}, 2, ${mouse}, 5, 5, 'active') returning id`,
  );
  const batch = (order: string, number: number) =>
    one(
      db,
      sql`insert into batches (order_id, number, quantity, state, opened_at)
        values (${order}, ${number}, 5, 'open', now()) returning id`,
    );
  const wands1 = await batch(wands, 1);
  const wands2 = await batch(wands, 2);
  const mice1 = await batch(mice, 1);
  await sql`insert into batch_parts (batch_id, part_id, required, margin)
    values (${wands1}, ${clip}, 10, 1), (${wands1}, ${handle}, 5, 1),
      (${wands2}, ${clip}, 10, 1), (${wands2}, ${handle}, 5, 1),
      (${mice1}, ${mouse}, 5, 0)`.execute(db);
  const run = (outcome: string) =>
    one(
      db,
      sql`insert into print_runs (printer_name, source, state, outcome, yields, created_at)
        values ('Mittens', 'manager', 'ended', ${outcome}, '{}', now()) returning id`,
    );
  const lot = (part: string, batchId: string | null, count: number) =>
    one(
      db,
      sql`insert into stock_lots (part_id, batch_id, count, filaments)
        values (${part}, ${batchId}, ${count}, '{}') returning id`,
    );
  const move = (
    lotId: string,
    delta: number,
    reason: string,
    batchId: string | null,
    runId: string | null,
  ) =>
    sql`insert into stock_movements (lot_id, delta, reason, batch_id, run_id)
      values (${lotId}, ${delta}, ${reason}, ${batchId}, ${runId})`.execute(db);

  const good = await run('complete');
  const mouseRun = await run('complete');
  // Lot counts are the sums of their movements, as the stock kept them.
  const clips1 = await lot(clip, wands1, 10);
  const clips2 = await lot(clip, wands2, 3);
  const freeClips = await lot(clip, null, 2);
  const handles1 = await lot(handle, wands1, 1);
  const handles2 = await lot(handle, wands2, 0);
  const freeHandles = await lot(handle, null, 2);
  const mice1Lot = await lot(mouse, mice1, 9);
  // 12 clips into batch 1, 2 rejected later and taken back: batch 1 holds 10.
  await move(clips1, 12, 'printed', wands1, good);
  await move(clips1, -2, 'corrected', wands1, good);
  // 5 clips printed beyond the open batch landed free; batch 2 took 3 of them when it opened.
  await move(freeClips, 5, 'printed', null, good);
  await move(freeClips, -3, 'reserved', wands2, null);
  await move(clips2, 3, 'reserved', wands2, null);
  // 3 handles counted by hand, reserved into batch 1, then 2 of them released back to free stock.
  await move(freeHandles, 3, 'corrected', null, null);
  await move(freeHandles, -3, 'reserved', wands1, null);
  await move(handles1, 3, 'reserved', wands1, null);
  await move(handles1, -2, 'released', wands1, null);
  await move(freeHandles, 2, 'released', wands1, null);
  // 6 handles into batch 2, all of them boxed since.
  await move(handles2, 6, 'printed', wands2, good);
  await move(handles2, -6, 'boxed', wands2, null);
  // 9 laser mice into an order of 5.
  await move(mice1Lot, 9, 'printed', mice1, mouseRun);
  await sql`insert into print_run_allocations (run_id, position, order_id, batch_id, part_id, count)
    values (${good}, 0, ${wands}, ${wands1}, ${clip}, 12)`.execute(db);
  return { clip, handle, mouse, wands, mice, good };
}

describe('migration 0125-remove-stock', () => {
  it('freezes each order’s parts made into the order before it drops the batches', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { clip, handle, mouse, wands, mice } = await farm(db);

    await migrateToLatest(db);

    const made = await sql<{ order_id: string; part_id: string; count: number }>`
      select order_id, part_id, count from order_made_parts`.execute(db);
    expect(new Set(made.rows.map((row) => JSON.stringify(row)))).toEqual(
      new Set(
        [
          // Batch 1 holds 10 (12 printed, 2 taken back), batch 2 holds the 3 it took from free stock.
          { order_id: wands, part_id: clip, count: 13 },
          // Batch 1 holds the 1 not released; batch 2 boxed its 6.
          { order_id: wands, part_id: handle, count: 7 },
          // 9 held, capped at the 5 the order needs.
          { order_id: mice, part_id: mouse, count: 5 },
        ].map((row) => JSON.stringify(row)),
      ),
    );
    const states = await sql<{ name: string; state: string }>`
      select name, state from orders order by name`.execute(db);
    expect(states.rows).toEqual([
      { name: 'Cat wands', state: 'active' },
      { name: 'Laser mice', state: 'done' },
    ]);
  });

  it('caps a count at the need with the margin over the whole order', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { clip, handle, wands } = await farm(db);
    // 30 more clips (need 20 + 10 % = 22) and 10 more handles (need 10 + 1 = 11) in batch lots.
    await sql`update stock_lots set count = count + 30
      where part_id = ${clip} and batch_id is not null and count = 10`.execute(db);
    await sql`update stock_lots set count = count + 10
      where part_id = ${handle} and batch_id is not null and count = 1`.execute(db);

    await migrateToLatest(db);

    const made = await sql<{ part_id: string; count: number }>`
      select part_id, count from order_made_parts where order_id = ${wands}`.execute(db);
    expect(Object.fromEntries(made.rows.map((row) => [row.part_id, row.count]))).toEqual({
      [clip]: 22,
      [handle]: 11,
    });
    const state = await sql<{
      state: string;
    }>`select state from orders where id = ${wands}`.execute(db);
    expect(state.rows[0]?.state).toBe('done');
  });

  it('drops stock, batches, the order queue columns, the setting and the permissions', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await farm(db);
    await sql`insert into farm_settings (key, value, updated_at)
      values ('stockFeature', '"on"', now()), ('visitToleranceMin', '20', now())`.execute(db);
    await sql`insert into roles (name, permissions, labels)
      values ('Cat keeper', ${['orders.view', 'stock.view', 'stock.adjust', 'batches.close']}, '{}')`.execute(
      db,
    );
    const user = await one(
      db,
      sql`insert into users (username, password_hash) values ('whiskers', 'hash') returning id`,
    );
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${user}, 'Collar', 'hash', ${['stock.view', 'orders.view']}, now())`.execute(db);

    await migrateToLatest(db);

    expect(await tables(db)).toEqual([]);
    for (const column of ['queue_id', 'priority', 'batch_size', 'last_batch_number']) {
      expect(await columns(db, 'orders')).not.toContain(column);
    }
    expect(await columns(db, 'print_run_allocations')).not.toContain('batch_id');
    expect(await columns(db, 'print_runs')).not.toContain('rejects_untaken');
    const allocations = await sql<{ count: number }>`
      select count from print_run_allocations`.execute(db);
    expect(allocations.rows).toEqual([{ count: 12 }]);
    const settings = await sql<{ key: string }>`select key from farm_settings order by key`.execute(
      db,
    );
    expect(settings.rows.map((row) => row.key)).toEqual(['visitToleranceMin']);
    const role = await sql<{ permissions: string[] }>`
      select permissions from roles where name = 'Cat keeper'`.execute(db);
    expect(role.rows[0]?.permissions).toEqual(['orders.view']);
    const token = await sql<{ permissions: string[] }>`
      select permissions from api_tokens where name = 'Collar'`.execute(db);
    expect(token.rows[0]?.permissions).toEqual(['orders.view']);
  });

  it('down brings the tables and columns back empty and drops the frozen counts', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await farm(db);
    const before = {
      orders: await columns(db, 'orders'),
      allocations: await columns(db, 'print_run_allocations'),
      runs: await columns(db, 'print_runs'),
    };

    await migrateToLatest(db);
    await migrateTo(db, BEFORE);

    expect(await tables(db)).toEqual(TABLES);
    expect(await columns(db, 'orders')).toEqual(before.orders);
    expect(await columns(db, 'print_run_allocations')).toEqual(before.allocations);
    expect(await columns(db, 'print_runs')).toEqual(before.runs);
    const orders = await sql<{ name: string; priority: number; batch_size: number }>`
      select o.name, o.priority, o.batch_size from orders o
      join queues q on q.id = o.queue_id order by o.name`.execute(db);
    expect(orders.rows).toEqual([
      { name: 'Cat wands', priority: 1, batch_size: 10 },
      { name: 'Laser mice', priority: 1, batch_size: 5 },
    ]);
    const made = await sql<{
      name: string;
    }>`select table_name as name from information_schema.tables
      where table_schema = 'public' and table_name = 'order_made_parts'`.execute(db);
    expect(made.rows).toEqual([]);
  });
});
