import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0138-location-assumed-days';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function modes(db: TestDatabase['db']): Promise<Record<string, string>> {
  const rows = await sql<{ name: string; mode: string }>`
    select name, mode from printers order by name`.execute(db);
  return Object.fromEntries(rows.rows.map((row) => [row.name, row.mode]));
}

async function addPrinter(db: TestDatabase['db'], name: string, mode?: string): Promise<void> {
  if (mode === undefined) {
    await sql`insert into printers (name, adapter, base_url)
      values (${name}, 'moonraker', 'http://127.0.0.1:7125')`.execute(db);
  } else {
    await sql`insert into printers (name, adapter, base_url, mode)
      values (${name}, 'moonraker', 'http://127.0.0.1:7125', ${mode})`.execute(db);
  }
}

describe('migration 0139-new-printers-manual', () => {
  it('keeps the mode of every existing printer', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await addPrinter(db, 'Mittens');
    await addPrinter(db, 'Socks', 'manual');
    await addPrinter(db, 'Tom', 'out_of_service');

    await migrateToLatest(db);

    expect(await modes(db)).toEqual({ Mittens: 'auto', Socks: 'manual', Tom: 'out_of_service' });
  });

  it('starts a printer added afterwards in manual mode, and down brings auto back', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await migrateToLatest(db);
    await addPrinter(db, 'Luna');
    expect(await modes(db)).toEqual({ Luna: 'manual' });

    await migrateTo(db, BEFORE);
    await addPrinter(db, 'Felix');
    expect(await modes(db)).toEqual({ Felix: 'auto', Luna: 'manual' });
  });
});
