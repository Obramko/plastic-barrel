import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0109-exception-other-hours';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0110-printer-job-history', () => {
  it('leaves every printer waiting for its history to be read, and keeps each job once', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await sql`insert into printers (name, adapter, base_url)
      values ('Tiger', 'moonraker', 'http://tiger.local'),
             ('Luna', 'moonraker', 'http://luna.local')`.execute(db);

    await migrateToLatest(db);

    const printers = await sql<{ name: string; history_imported_at: Date | null }>`
      select name, history_imported_at from printers order by name`.execute(db);
    expect(printers.rows).toEqual([
      { name: 'Luna', history_imported_at: null },
      { name: 'Tiger', history_imported_at: null },
    ]);

    const tiger = await sql<{ id: string }>`select id from printers where name = 'Tiger'`.execute(
      db,
    );
    const id = tiger.rows[0]?.id;
    const insert = () =>
      sql`insert into printer_job_history
        (printer_id, job_id, filename, status, started_at, imported_at)
        values (${id}, '00002a', 'laser-mouse.gcode', 'completed', now(), now())`.execute(db);
    await insert();
    await expect(insert()).rejects.toThrow(/duplicate key/);
  });
});
