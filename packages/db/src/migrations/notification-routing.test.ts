import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0140-heater-bed-measurement';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function stored(db: TestDatabase['db']): Promise<string[]> {
  const rows = await sql<{ name: string; key: string; value: string }>`
    select u.username as name, s.key, s.value::text as value
    from user_settings s join users u on u.id = s.user_id
    order by u.username, s.key`.execute(db);
  return rows.rows.map((row) => `${row.name} ${row.key}=${row.value}`);
}

describe('migration 0141-notification-routing', () => {
  it('turns "print finished" in chat into the Visit row of every channel, and back', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const users = await sql<{ id: string; username: string }>`
      insert into users (username, password_hash)
      values ('whiskers', 'hash'), ('tabby', 'hash'), ('mittens', 'hash')
      returning id, username`.execute(db);
    const id = (name: string) => users.rows.find((row) => row.username === name)?.id;
    await sql`insert into user_settings (user_id, key, value) values
      (${id('whiskers')}, 'printFinishedInChat', '"on"'),
      (${id('tabby')}, 'printFinishedInChat', '"off"'),
      (${id('tabby')}, 'wakeOnFailure', '"on"')`.execute(db);

    await migrateToLatest(db);

    expect(await stored(db)).toEqual([
      'tabby wakeOnFailure="on"',
      'whiskers notifyVisitGoogleChat="ring"',
      'whiskers notifyVisitTelegram="ring"',
    ]);
    const farm = await sql`select key from farm_settings where key like 'notify%'`.execute(db);
    expect(farm.rows).toEqual([]);

    await migrateTo(db, BEFORE);

    expect(await stored(db)).toEqual([
      'tabby wakeOnFailure="on"',
      'whiskers printFinishedInChat="on"',
    ]);
  });
});
