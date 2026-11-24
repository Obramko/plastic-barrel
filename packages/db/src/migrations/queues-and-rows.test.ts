import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0125-remove-stock';
const MIGRATION = '0126-queues-and-rows';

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

async function tableExists(db: Db, table: string): Promise<boolean> {
  const found = await sql<{ name: string }>`select table_name as name
    from information_schema.tables
    where table_schema = 'public' and table_name = ${table}`.execute(db);
  return found.rows.length > 0;
}

interface QueueRow {
  preset: string | null;
  name: string | null;
  position: number;
  ends: string;
  spool_lasts: boolean;
}

async function queuesOf(db: Db, column: 'location_id' | 'printer_id', id: string) {
  const found = await sql<QueueRow>`select preset, name, position, ends, spool_lasts
    from queues where ${sql.ref(column)} = ${id} order by position`.execute(db);
  return found.rows;
}

/** Two locations, Whiskers and Mittens at work, Tom archived, the old queue "Main" serving them. */
async function farm(db: Db) {
  const catRoom = await one(db, sql`select id from locations where is_default limit 1`);
  const garage = await one(
    db,
    sql`insert into locations (name, sort) values ('Garage', 2) returning id`,
  );
  const printer = (name: string, archived: boolean) =>
    one(
      db,
      sql`insert into printers (name, adapter, base_url, archived_at)
        values (${name}, 'moonraker', ${`http://${name.toLowerCase()}.test`},
          ${archived ? sql`now()` : sql`null`}) returning id`,
    );
  const whiskers = await printer('Whiskers', false);
  await sql`insert into print_runs (printer_name, source, state, outcome, yields, created_at)
    values ('Whiskers', 'manager', 'ended', 'complete', '{}', now())`.execute(db);
  const mittens = await printer('Mittens', false);
  const tom = await printer('Tom', true);
  await sql`insert into roles (name, permissions, labels, is_admin)
    values ('shift', ${['orders.manage', 'orders.view']}, '{}', false),
           ('watchers', ${['orders.view']}, '{}', false)`.execute(db);
  return { catRoom, garage, whiskers, mittens, tom };
}

describe(`migration ${MIGRATION}`, () => {
  it('gives every location its four queues and every printer its Manual queue', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { catRoom, garage, whiskers, mittens, tom } = await farm(db);

    await migrateTo(db, MIGRATION);

    for (const location of [catRoom, garage]) {
      expect(await queuesOf(db, 'location_id', location)).toEqual([
        { preset: 'manual', name: null, position: 0, ends: 'any', spool_lasts: false },
        { preset: 'day', name: null, position: 1, ends: 'here', spool_lasts: false },
        { preset: 'night', name: null, position: 2, ends: 'away', spool_lasts: true },
        { preset: 'rest', name: null, position: 3, ends: 'any', spool_lasts: false },
      ]);
    }
    for (const printer of [whiskers, mittens, tom]) {
      expect(await queuesOf(db, 'printer_id', printer)).toEqual([
        { preset: 'manual', name: null, position: 0, ends: 'any', spool_lasts: false },
      ]);
    }
    expect(await tableExists(db, 'queue_printers')).toBe(false);
    // A run printed for an order before queues and rows is in the frozen count: it credits nothing.
    const old = await sql<{
      credits: boolean;
    }>`select credits_orders as credits from print_runs`.execute(db);
    expect(old.rows).toEqual([{ credits: false }]);
    const own = await sql<{ own: boolean }>`select own_queues_only as own from printers
      where id = ${whiskers}`.execute(db);
    expect(own.rows[0]?.own).toBe(false);
  });

  it('gives queues.rows to roles that lay out work, once', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await farm(db);

    await migrateTo(db, MIGRATION);

    const roles = await sql<{ name: string; permissions: string[] }>`select name, permissions
      from roles where name in ('shift', 'watchers') order by name`.execute(db);
    const [shift, watchers] = roles.rows;
    expect(shift?.permissions.filter((name) => name === 'queues.rows')).toHaveLength(1);
    expect(watchers?.permissions).not.toContain('queues.rows');
  });

  it('keeps one Manual queue per location and per printer', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { catRoom } = await farm(db);
    await migrateTo(db, MIGRATION);

    await expect(
      sql`insert into queues (location_id, preset, position, ends, spool_lasts)
        values (${catRoom}, 'manual', 4, 'any', false)`.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`insert into queues (position, ends, spool_lasts, name)
        values (5, 'any', false, 'Nowhere')`.execute(db),
    ).rejects.toThrow();
  });

  it('goes down to the old queue Main served by the printers at work, and up again', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { mittens } = await farm(db);
    await migrateTo(db, MIGRATION);

    await migrateTo(db, BEFORE);

    const main = await sql<{ name: string }>`select name from queues`.execute(db);
    expect(main.rows.map((row) => row.name)).toEqual(['Main']);
    const serving = await sql<{ id: string }>`select printer_id as id from queue_printers`.execute(
      db,
    );
    expect(serving.rows.map((row) => row.id)).toContain(mittens);
    expect(serving.rows).toHaveLength(2);

    await migrateTo(db, MIGRATION);
    expect(await tableExists(db, 'queue_rows')).toBe(true);
  });
});
