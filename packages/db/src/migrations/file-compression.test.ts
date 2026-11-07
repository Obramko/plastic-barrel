import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0065-pause';
const AFTER = '0066-file-compression';
const SHA = 'a'.repeat(64);

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

/** A database at `BEFORE` with one stored file of 1234 bytes. */
async function withFile(): Promise<TestDatabase> {
  test = await createTestDatabase({ migrateTo: BEFORE });
  await sql`
    insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at)
    values (${SHA}, 'disk', 1234, 'text/x-gcode', now(), now())`.execute(test.db);
  return test;
}

describe('0066-file-compression', () => {
  it('the migration fills stored_bytes from size_bytes', async () => {
    const { db } = await withFile();
    await migrateTo(db, AFTER);
    const row = await db
      .selectFrom('stored_files')
      .select(['stored_bytes', 'zstd_level'])
      .executeTakeFirstOrThrow();
    expect(Number(row.stored_bytes)).toBe(1234);
    expect(row.zstd_level).toBeNull();
  });

  it('down refuses while a compressed file exists', async () => {
    const { db } = await withFile();
    await migrateTo(db, AFTER);
    await db.updateTable('stored_files').set({ zstd_level: 3 }).execute();
    await expect(migrateTo(db, BEFORE)).rejects.toThrow(/Repack/);
    const row = await db.selectFrom('stored_files').select('zstd_level').executeTakeFirstOrThrow();
    expect(row.zstd_level).toBe(3);
  });

  it('down drops the columns when every file is plain', async () => {
    const { db } = await withFile();
    await migrateTo(db, AFTER);
    await migrateTo(db, BEFORE);
    const { rows } = await sql<{ column_name: string }>`
      select column_name from information_schema.columns
      where table_name = 'stored_files' and column_name in ('stored_bytes', 'zstd_level')`.execute(
      db,
    );
    expect(rows).toEqual([]);
  });
});
