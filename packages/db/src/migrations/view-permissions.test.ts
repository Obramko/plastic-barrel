import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from '../test-db.ts';

const BEFORE = '0078-shift-notices';
const VIEWS = ['catalog.view', 'orders.view', 'queues.view', 'rejects.view', 'stock.view'];

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0079-view-permissions', () => {
  it('gives the five production views to every role and every token, once', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('packers', ${['printers.view']}, '{}', false),
             ('watchers', ${['stock.view']}, '{}', false)`.execute(db);
    const owner = await insertOldUser(db, 'ginger', ['packers']);
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${owner}, 'cat bot', 'hash', ${['channels.link']}, '2026-11-01T00:00:00Z')`.execute(
      db,
    );

    await migrateTo(db, '0079-view-permissions');

    const roles = await sql<{ name: string; permissions: string[] }>`select name, permissions
      from roles order by name`.execute(db);
    for (const role of roles.rows) {
      for (const view of VIEWS) {
        expect(
          role.permissions.filter((name) => name === view),
          `${role.name} ${view}`,
        ).toHaveLength(1);
      }
      expect(role.permissions, role.name).not.toContain('presence.view');
    }
    expect(roles.rows.find((role) => role.name === 'packers')?.permissions).toContain(
      'printers.view',
    );
    const tokens = await sql<{ permissions: string[] }>`select permissions from api_tokens`.execute(
      db,
    );
    expect([...(tokens.rows[0]?.permissions ?? [])].sort()).toEqual(
      ['channels.link', ...VIEWS].sort(),
    );
  });
});
