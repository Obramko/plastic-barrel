import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from '../test-db.ts';

const BEFORE = '0104-plate-version-projects';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0105-presence-set-by', () => {
  it('gives presence.report to every role and token that held presence.manage, once', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('planners', ${['presence.manage']}, '{}', false),
             ('reporters', ${['presence.manage', 'presence.report']}, '{}', false),
             ('feeders', ${['printers.operate']}, '{}', false)`.execute(db);
    const owner = await insertOldUser(db, 'ginger', ['planners']);
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${owner}, 'cat bot', 'hash', ${['presence.manage']}, '2026-11-01T00:00:00Z'),
             (${owner}, 'cat feeder', 'hash2', ${['printers.view']}, '2026-11-01T00:00:00Z')`.execute(
      db,
    );

    await migrateToLatest(db);

    const roles = await sql<{ name: string; permissions: string[] }>`select name, permissions
      from roles where name in ('planners', 'reporters', 'feeders') order by name`.execute(db);
    expect(
      roles.rows.map((role) => [
        role.name,
        role.permissions.filter((name) => name === 'presence.report').length,
      ]),
    ).toEqual([
      ['feeders', 0],
      ['planners', 1],
      ['reporters', 1],
    ]);
    const tokens = await sql<{ name: string; permissions: string[] }>`select name, permissions
      from api_tokens order by name`.execute(db);
    expect(tokens.rows.map((token) => [token.name, token.permissions])).toEqual([
      ['cat bot', ['presence.manage', 'presence.report']],
      ['cat feeder', ['printers.view']],
    ]);
  });
});
