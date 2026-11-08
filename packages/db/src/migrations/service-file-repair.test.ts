import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0076-bound-printer-files';
const AFTER = '0077-service-file-repair';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

/** A database with one printer, at `BEFORE`; the printer's id comes back. */
async function withPrinter(): Promise<{ db: TestDatabase['db']; printerId: string }> {
  test = await createTestDatabase({ migrateTo: BEFORE });
  const printerId = randomUUID();
  await sql`
    insert into printers (id, name, adapter, base_url, created_at)
    values (${printerId}, 'Luna', 'moonraker', 'http://127.0.0.1:1', now())`.execute(test.db);
  return { db: test.db, printerId };
}

function putFile(db: TestDatabase['db'], printerId: string, path: string, action: string) {
  return sql`
    insert into printer_files (printer_id, path, sha256, size_bytes, modified_at, uploaded_at, origin, service_action)
    values (${printerId}, ${path}, ${'a'.repeat(64)}, 10, now(), now(), 'uploaded', ${action})`.execute(
    db,
  );
}

describe('0077-service-file-repair', () => {
  it('a service file may be Repair afterwards and not before', async () => {
    const { db, printerId } = await withPrinter();
    await expect(putFile(db, printerId, 'Repair.gcode', 'repair')).rejects.toThrow(/check/i);
    await migrateTo(db, AFTER);
    await putFile(db, printerId, 'Repair.gcode', 'repair');
    await expect(putFile(db, printerId, 'Purr.gcode', 'purr')).rejects.toThrow(/check/i);
  });

  it('down forgets the Repair files and keeps the others', async () => {
    const { db, printerId } = await withPrinter();
    await migrateTo(db, AFTER);
    await putFile(db, printerId, 'Repair.gcode', 'repair');
    await putFile(db, printerId, 'Cleared.gcode', 'cleared');
    await migrateTo(db, BEFORE);
    const rows = await db.selectFrom('printer_files').select('path').execute();
    expect(rows).toEqual([{ path: 'Cleared.gcode' }]);
  });
});
