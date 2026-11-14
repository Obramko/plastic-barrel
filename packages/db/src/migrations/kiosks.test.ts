import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function columns(test: TestDatabase, table: string): Promise<string[]> {
  const result = await sql<{ column_name: string }>`select column_name
    from information_schema.columns where table_name = ${table} order by column_name`.execute(
    test.db,
  );
  return result.rows.map((row) => row.column_name);
}

describe('migration 0102-kiosks', () => {
  it('adds kiosks, what they show, screens on sessions and pairings, and takes them away again', async () => {
    test = await createTestDatabase({ fromScratch: true });
    expect(await columns(test, 'kiosks')).toEqual([
      'created_at',
      'kind',
      'name',
      'shows_all',
      'user_id',
    ]);
    expect(await columns(test, 'kiosk_shows')).toEqual([
      'id',
      'kiosk_id',
      'location_id',
      'place_id',
      'printer_id',
    ]);
    expect(await columns(test, 'kiosk_pairings')).toEqual([
      'approved_by',
      'code_hash',
      'created_at',
      'expires_at',
      'id',
      'kind',
      'kiosk_id',
      'screen_name',
      'secret_hash',
    ]);
    expect(await columns(test, 'sessions')).toEqual([
      'connected_at',
      'connected_by',
      'expires_at',
      'id',
      'last_seen_at',
      'screen_id',
      'screen_name',
      'user_id',
    ]);

    await migrateTo(test.db, '0101-light-log-message');
    expect(await columns(test, 'kiosks')).toEqual([]);
    expect(await columns(test, 'kiosk_shows')).toEqual([]);
    expect(await columns(test, 'kiosk_pairings')).toEqual([]);
    expect(await columns(test, 'sessions')).toEqual(['expires_at', 'id', 'user_id']);
  });

  it('keeps one thing per row of what a kiosk shows', async () => {
    test = await createTestDatabase();
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('kiosk-0a1b2c3d', '!') returning id`.execute(db);
    const kioskId = user.rows[0]?.id;
    await sql`insert into kiosks (user_id, name, kind, created_at)
      values (${kioskId}, 'Farm screen', 'touch', now())`.execute(db);
    await expect(
      sql`insert into kiosk_shows (kiosk_id) values (${kioskId})`.execute(db),
    ).rejects.toThrow();
    const other = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('kiosk-4e5f6a7b', '!') returning id`.execute(db);
    await expect(
      sql`insert into kiosks (user_id, name, kind, created_at)
        values (${other.rows[0]?.id}, 'Cat tower', 'phone', now())`.execute(db),
    ).rejects.toThrow();
  });
});
