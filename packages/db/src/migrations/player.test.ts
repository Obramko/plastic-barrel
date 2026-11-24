import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0126-queues-and-rows';
const MIGRATION = '0127-player';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0127, the player', () => {
  it('leaves the switch where it was and lets the history take the player', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    await sql`insert into farm_settings (key, value, updated_at) values ('schedulerMode', '"off"', now())`.execute(
      db,
    );
    await migrateTo(db, MIGRATION);
    const mode = await sql<{ value: unknown }>`select value from farm_settings
      where key = 'schedulerMode'`.execute(db);
    expect(mode.rows[0]?.value).toBe('off');
    await sql`insert into scheduler_mode_changes (from_mode, to_mode, changed_by_name, at)
      values ('off', 'player', 'whiskers', now())`.execute(db);
  });

  it('down turns the player off and drops the log', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    await sql`insert into farm_settings (key, value, updated_at) values ('schedulerMode', '"player"', now())`.execute(
      db,
    );
    await sql`insert into scheduler_mode_changes (from_mode, to_mode, changed_by_name, at)
      values ('off', 'player', 'whiskers', now())`.execute(db);
    await migrateTo(db, BEFORE);
    const mode = await sql<{ value: unknown }>`select value from farm_settings
      where key = 'schedulerMode'`.execute(db);
    expect(mode.rows[0]?.value).toBe('off');
    const changes = await sql<{
      n: number;
    }>`select count(*)::int as n from scheduler_mode_changes`.execute(db);
    expect(changes.rows[0]?.n).toBe(0);
    const table = await sql<{
      name: string;
    }>`select table_name as name from information_schema.tables
      where table_name = 'player_decisions'`.execute(db);
    expect(table.rows).toEqual([]);
  });
});
