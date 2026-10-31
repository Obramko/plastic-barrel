import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0043-archive-permissions';
const AFTER = '0044-notification-group';

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
});

afterEach(async () => {
  await test.drop();
});

async function whiskers(): Promise<string> {
  const { rows } = await sql<{ id: string }>`
    insert into users (username, password_hash) values ('whiskers', 'hash') returning id`.execute(
    test.db,
  );
  return rows[0]?.id as string;
}

async function keys(table: 'farm_settings' | 'user_settings'): Promise<string[]> {
  const { rows } = await sql<{
    key: string;
  }>`select key from ${sql.table(table)} order by key`.execute(test.db);
  return rows.map((row) => row.key);
}

describe('migration 0044', () => {
  it('moves the farm grouping window to its new name and drops personal values of the old one', async () => {
    const user = await whiskers();
    await migrateTo(test.db, BEFORE);
    await sql`insert into farm_settings (key, value, updated_at)
      values ('telegramGroupS', '45', now()), ('language', '"uk"', now())`.execute(test.db);
    await sql`insert into user_settings (user_id, key, value)
      values (${user}, 'telegramGroupS', '5'), (${user}, 'language', '"en"')`.execute(test.db);

    await migrateTo(test.db, AFTER);

    const farm = await sql<{ key: string; value: unknown }>`
      select key, value from farm_settings where key = 'notificationGroupS'`.execute(test.db);
    expect(farm.rows).toEqual([{ key: 'notificationGroupS', value: 45 }]);
    expect(await keys('farm_settings')).toEqual(['language', 'notificationGroupS']);
    expect(await keys('user_settings')).toEqual(['language']);
  });

  it('moves the farm value back and drops every other value of the new names on the way down', async () => {
    const user = await whiskers();
    await migrateToLatest(test.db);
    await sql`insert into farm_settings (key, value, updated_at)
      values ('notificationGroupS', '60', now()), ('closedMessages', '"mark"', now())`.execute(
      test.db,
    );
    await sql`insert into user_settings (user_id, key, value)
      values (${user}, 'notificationGroupS', '5'), (${user}, 'closedMessages', '"mark"'),
        (${user}, 'language', '"en"')`.execute(test.db);

    await migrateTo(test.db, BEFORE);

    expect(await keys('farm_settings')).toEqual(['telegramGroupS']);
    expect(await keys('user_settings')).toEqual(['language']);
  });
});
