import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0128-queue-colours';
const MIGRATION = '0129-queue-schedulers';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function tokenOf(db: TestDatabase['db'], name: string): Promise<string> {
  const user = await sql<{ id: string }>`insert into users (username, password_hash)
    values (${name}, 'not-a-hash') returning id`.execute(db);
  const token = await sql<{
    id: string;
  }>`insert into api_tokens (user_id, name, token_hash, created_at)
    values (${user.rows[0]?.id}, ${name}, ${`hash-${name}`}, now()) returning id`.execute(db);
  return token.rows[0]?.id ?? '';
}

describe('migration 0129, a scheduler per queue', () => {
  it('puts every queue on the player and turns the player switch into on', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    await sql`insert into farm_settings (key, value, updated_at) values ('schedulerMode', '"player"', now())`.execute(
      db,
    );
    await sql`insert into scheduler_mode_changes (from_mode, to_mode, changed_by_name, at)
      values ('off', 'player', 'whiskers', now())`.execute(db);
    await migrateTo(db, MIGRATION);
    const mode = await sql<{ value: unknown }>`select value from farm_settings
      where key = 'schedulerMode'`.execute(db);
    expect(mode.rows[0]?.value).toBe('on');
    const changes = await sql<{
      to_mode: string;
    }>`select to_mode from scheduler_mode_changes`.execute(db);
    expect(changes.rows).toEqual([{ to_mode: 'on' }]);
    const schedulers = await sql<{
      scheduler_id: string;
    }>`select distinct scheduler_id from queues`.execute(db);
    expect(schedulers.rows).toEqual([{ scheduler_id: 'player' }]);
    await expect(
      sql`insert into scheduler_mode_changes (from_mode, to_mode, changed_by_name, at)
        values ('on', 'player', 'whiskers', now())`.execute(db),
    ).rejects.toThrow();
  });

  it('keeps an outside scheduler when its token goes', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    const token = await tokenOf(db, 'mittens');
    await sql`insert into outside_schedulers (id, name, token_id, imagines, registered_at)
      values ('longest-plate-first', 'Longest plate first', ${token}, true, now())`.execute(db);
    await sql`delete from api_tokens where id = ${token}`.execute(db);
    const left = await sql<{
      token_id: string | null;
    }>`select token_id from outside_schedulers`.execute(db);
    expect(left.rows).toEqual([{ token_id: null }]);
    await expect(
      sql`insert into outside_schedulers (id, name, imagines, registered_at)
        values ('Longest Plate', 'Longest plate first', true, now())`.execute(db),
    ).rejects.toThrow();
  });

  it('down turns on back into the player and drops the schedulers', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    await sql`insert into farm_settings (key, value, updated_at) values ('schedulerMode', '"on"', now())`.execute(
      db,
    );
    await migrateTo(db, BEFORE);
    const mode = await sql<{ value: unknown }>`select value from farm_settings
      where key = 'schedulerMode'`.execute(db);
    expect(mode.rows[0]?.value).toBe('player');
    const columns = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.columns
      where table_name = 'queues' and column_name = 'scheduler_id'`.execute(db);
    expect(columns.rows[0]?.n).toBe(0);
    const table = await sql<{
      name: string;
    }>`select table_name as name from information_schema.tables
      where table_name = 'outside_schedulers'`.execute(db);
    expect(table.rows).toEqual([]);
  });
});
