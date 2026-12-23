import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0134-filament-out';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function columns(db: TestDatabase['db'], table: string): Promise<string[]> {
  const found = await sql<{ name: string }>`select column_name as name
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}`.execute(db);
  return found.rows.map((row) => row.name);
}

describe('migration 0136-unread-fields', () => {
  it('deletes the stored values of the settings nothing reads, on every level', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('whiskers', 'hash') returning id`.execute(db);
    const userId = user.rows[0]?.id;
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    const locationId = location.rows[0]?.id;
    await sql`insert into farm_settings (key, value, updated_at)
      values ('shiftEndWaitMin', '15', now()), ('spoolChangeMinS', '120', now()),
        ('spoolChangeMaxS', '300', now())`.execute(db);
    await sql`insert into user_settings (user_id, key, value)
      values (${userId}, 'spoolChangeMinS', '90'), (${userId}, 'clearMinS', '20')`.execute(db);
    await sql`insert into setting_values (level, target_id, key, value, updated_at)
      values ('location', ${locationId}, 'spoolChangeMinS', '60', now())`.execute(db);

    // No further: a later migration may store values of its own.
    await migrateTo(db, '0136-unread-fields');

    const keys = await sql<{ key: string }>`
      select key from farm_settings union all select key from user_settings
      union all select key from setting_values order by key`.execute(db);
    expect(keys.rows.map((row) => row.key)).toEqual(['clearMinS', 'spoolChangeMaxS']);
  });

  it('drops the shift-end wait and outcome, and down brings them back empty', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('whiskers', 'hash') returning id`.execute(db);
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    await sql`insert into shift_end_questions
      (user_id, location_id, day, shown_at, asked_at, asks, waits_until, outcome)
      values (${user.rows[0]?.id}, ${location.rows[0]?.id}, '2026-11-06', now(), now(), 1,
        now(), '{"started": false}')`.execute(db);

    await migrateToLatest(db);
    const after = await columns(db, 'shift_end_questions');
    expect(after).not.toContain('waits_until');
    expect(after).not.toContain('outcome');
    const kept = await sql<{ asks: number }>`select asks from shift_end_questions`.execute(db);
    expect(kept.rows).toEqual([{ asks: 1 }]);

    await migrateTo(db, BEFORE);
    const back = await sql<{ waits_until: Date | null; outcome: unknown }>`
      select waits_until, outcome from shift_end_questions`.execute(db);
    expect(back.rows).toEqual([{ waits_until: null, outcome: null }]);
  });

  it('drops the mixing switch of colour rules, and down brings it back off', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    for (const table of ['order_colour_rules', 'queue_row_colour_rules']) {
      expect(await columns(db, table), table).toContain('mixing');
    }

    await migrateToLatest(db);
    for (const table of ['order_colour_rules', 'queue_row_colour_rules']) {
      expect(await columns(db, table), table).not.toContain('mixing');
    }

    await migrateTo(db, BEFORE);
    const back = await sql<{ table: string; nullable: string; fallback: string | null }>`
      select table_name as table, is_nullable as nullable, column_default as fallback
      from information_schema.columns
      where table_schema = 'public' and column_name = 'mixing' order by table_name`.execute(db);
    expect(back.rows).toEqual([
      { table: 'order_colour_rules', nullable: 'NO', fallback: null },
      { table: 'queue_row_colour_rules', nullable: 'NO', fallback: null },
    ]);
  });
});
