import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0041-lights';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0042-printer-archive', () => {
  it('renames duplicate names by created_at', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    // Inserted out of order on purpose: created_at, not insertion order, decides who keeps the name.
    for (const [name, createdAt] of [
      ['Mittens', '2026-10-01T10:02:00Z'],
      ['Whiskers', '2026-10-01T10:03:00Z'],
      ['mittens ', '2026-10-01T10:01:00Z'],
      ['Mittens', '2026-10-01T10:00:00Z'],
    ] as const) {
      await sql`insert into printers (name, adapter, base_url, created_at)
        values (${name}, 'moonraker', 'http://cat.local', ${createdAt})`.execute(db);
    }

    await migrateToLatest(db);

    const { rows } = await sql<{ name: string }>`select name from printers
      order by created_at, id`.execute(db);
    expect(rows.map((r) => r.name)).toEqual(['Mittens', 'mittens (2)', 'Mittens (3)', 'Whiskers']);
  });

  it('skips a suffix that another printer already carries', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    for (const [name, createdAt] of [
      ['Whiskers', '2026-10-01T10:00:00Z'],
      ['whiskers', '2026-10-01T10:01:00Z'],
      ['Whiskers (2)', '2026-10-01T10:02:00Z'],
    ] as const) {
      await sql`insert into printers (name, adapter, base_url, created_at)
        values (${name}, 'moonraker', 'http://cat.local', ${createdAt})`.execute(db);
    }

    await migrateToLatest(db);

    const { rows } = await sql<{ name: string }>`select name from printers
      order by created_at, id`.execute(db);
    expect(rows.map((r) => r.name)).toEqual(['Whiskers', 'whiskers (3)', 'Whiskers (2)']);
  });

  it('leaves unique names untouched', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    for (const name of ['Mittens', 'Whiskers', 'Biscuit']) {
      await sql`insert into printers (name, adapter, base_url)
        values (${name}, 'moonraker', 'http://cat.local')`.execute(db);
    }

    await migrateToLatest(db);

    const { rows } = await sql<{ name: string }>`select name from printers order by name`.execute(
      db,
    );
    expect(rows.map((r) => r.name)).toEqual(['Biscuit', 'Mittens', 'Whiskers']);
  });
});
