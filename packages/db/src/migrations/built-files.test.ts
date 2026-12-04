import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0148-service-file-repair-all-rejected';
const AFTER = '0149-built-files';
const WAND = 'a'.repeat(64);
const MARKED = 'b'.repeat(64);

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

/** A database at `AFTER` with a wand's original and, when asked, its copy built from it. */
async function withFiles(built: boolean): Promise<TestDatabase> {
  test = await createTestDatabase({ migrateTo: AFTER });
  await sql`
    insert into stored_files (sha256, backend, size_bytes, stored_bytes, media_type, created_at, touched_at)
    values (${WAND}, 'disk', 1234, 1234, 'text/x-gcode', now(), now())`.execute(test.db);
  if (built) {
    await sql`
      insert into stored_files (sha256, backend, size_bytes, stored_bytes, media_type, created_at, touched_at)
      values (${MARKED}, 'built', 1300, 0, 'text/x-gcode', now(), now())`.execute(test.db);
    await sql`
      insert into built_files (sha256, source_sha256, recipe, argument)
      values (${MARKED}, ${WAND}, 'version-marker-1', '6b1f3c2e-9a4d-4e8f-b7c1-2d5e8f0a3b6c')`.execute(
      test.db,
    );
  }
  return test;
}

describe('0149-built-files', () => {
  it('a source cannot go while a file is built from it', async () => {
    const { db } = await withFiles(true);
    await expect(sql`delete from stored_files where sha256 = ${WAND}`.execute(db)).rejects.toThrow(
      /built_files/,
    );
    await sql`delete from stored_files where sha256 = ${MARKED}`.execute(db);
    const { rows } = await sql`select * from built_files`.execute(db);
    expect(rows).toEqual([]);
  });

  it('down refuses while a built file exists', async () => {
    const { db } = await withFiles(true);
    await expect(migrateTo(db, BEFORE)).rejects.toThrow(/backup/);
  });

  it('down drops the table when no file is built', async () => {
    const { db } = await withFiles(false);
    await migrateTo(db, BEFORE);
    const { rows } = await sql<{ name: string | null }>`
      select to_regclass('built_files')::text as name`.execute(db);
    expect(rows[0]?.name).toBeNull();
  });
});
