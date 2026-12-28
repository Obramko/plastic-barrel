import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from '../test-db.ts';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0183-part-merges', () => {
  it('lets every role and token that manages the catalog merge parts, and no other', async () => {
    test = await createTestDatabase({ migrateTo: '0182-fill-jobs' });
    const db = test.db;
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('makers', ${['catalog.manage']}, '{}', false),
             ('packers', ${['catalog.view']}, '{}', false)`.execute(db);
    const owner = await insertOldUser(db, 'ginger', ['makers']);
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${owner}, 'cat bot', 'hash', ${['catalog.manage']}, '2026-12-01T00:00:00Z')`.execute(
      db,
    );

    await migrateTo(db, '0183-part-merges');

    const { rows } = await sql<{ name: string; permissions: string[] }>`
      select name, permissions from roles where name in ('makers', 'packers')
      union all select name, permissions from api_tokens order by name`.execute(db);
    expect(rows).toEqual([
      { name: 'cat bot', permissions: ['catalog.manage', 'catalog.merge'] },
      { name: 'makers', permissions: ['catalog.manage', 'catalog.merge'] },
      { name: 'packers', permissions: ['catalog.view'] },
    ]);
  });
});
