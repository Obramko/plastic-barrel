import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0027-stored-files';
const AFTER = '0028-config-files';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

let test: TestDatabase | undefined;

/** The database of the running test. */
function db() {
  if (test === undefined) throw new Error('No test database');
  return test.db;
}

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function printer(name: string): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into printers (name, adapter, base_url)
    values (${name}, 'moonraker', 'http://cat.local') returning id`.execute(db());
  return rows[0]?.id as string;
}

async function backup(printerId: string, path: string, content: string, hash = sha(content)) {
  await sql`insert into config_blobs (printer_id, sha256, content)
    values (${printerId}, ${hash}, ${content}) on conflict do nothing`.execute(db());
  const { rows } = await sql<{ id: number }>`insert into config_versions
      (printer_id, path, sha256, size_bytes, modified_at, taken_at)
    values (${printerId}, ${path}, ${hash}, ${Buffer.byteLength(content)}, now(), now())
    returning id`.execute(db());
  return rows[0]?.id as number;
}

async function applied(): Promise<string[]> {
  const { rows } = await sql<{
    name: string;
  }>`select name from kysely_migration order by name`.execute(db());
  return rows.map((row) => row.name);
}

describe('migration 0028-config-files', () => {
  it('moves each content once into the database backend, with a use per version', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const mittens = await printer('Mittens');
    const whiskers = await printer('Whiskers');
    const shared = '[printer]\nkinematics: corexy\n# purr\n';
    const first = await backup(mittens, 'printer.cfg', shared);
    const second = await backup(whiskers, 'printer.cfg', shared);
    const third = await backup(whiskers, 'macros.cfg', '[gcode_macro FEED_CAT]\ngcode: M117 Мяу\n');
    await sql`insert into config_versions (printer_id, path, sha256, size_bytes, modified_at, taken_at)
      values (${mittens}, 'old.cfg', null, null, null, now())`.execute(test.db);

    await migrateTo(test.db, AFTER);

    const files = await sql<{
      sha256: string;
      backend: string;
      size_bytes: string;
      media_type: string;
    }>`
      select sha256, backend, size_bytes, media_type from stored_files order by sha256`.execute(
      test.db,
    );
    expect(files.rows).toHaveLength(2);
    for (const file of files.rows) {
      expect(file.backend).toBe('database');
      expect(file.media_type).toBe('text/plain; charset=utf-8');
    }
    const bytes = await sql<{ bytes: Buffer }>`select bytes from stored_file_bytes
      where sha256 = ${sha(shared)}`.execute(test.db);
    expect(bytes.rows[0]?.bytes.toString('utf8')).toBe(shared);
    const uses = await sql<{ sha256: string; consumer: string; ref_id: string; role: string }>`
      select sha256, consumer, ref_id, role from file_usage order by ref_id::int`.execute(test.db);
    expect(uses.rows).toEqual([
      { sha256: sha(shared), consumer: 'config_version', ref_id: String(first), role: 'content' },
      { sha256: sha(shared), consumer: 'config_version', ref_id: String(second), role: 'content' },
      {
        sha256: sha('[gcode_macro FEED_CAT]\ngcode: M117 Мяу\n'),
        consumer: 'config_version',
        ref_id: String(third),
        role: 'content',
      },
    ]);
    // The old copies stay until a later migration has checked them.
    const blobs = await sql<{ n: number }>`select count(*)::int as n from config_blobs`.execute(
      test.db,
    );
    expect(blobs.rows[0]?.n).toBe(3);
    // The versions now point at the stored files.
    await expect(
      sql`delete from stored_files where sha256 = ${sha(shared)}`.execute(test.db),
    ).rejects.toThrow();
  });

  it('stops without changing anything when a content does not match its hash', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const mittens = await printer('Mittens');
    await backup(mittens, 'printer.cfg', '[printer]\n', sha('something else'));

    await expect(migrateTo(test.db, AFTER)).rejects.toThrow('do not match their SHA-256');

    expect(await applied()).not.toContain(AFTER);
    const files = await sql<{ n: number }>`select count(*)::int as n from stored_files`.execute(
      test.db,
    );
    expect(files.rows[0]?.n).toBe(0);
  });

  it('finishes on a second run after a failure halfway through', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const mittens = await printer('Mittens');
    await backup(mittens, 'printer.cfg', '[printer]\n');
    await backup(mittens, 'macros.cfg', '[gcode_macro PURR]\n', sha('something else'));
    await expect(migrateTo(test.db, AFTER)).rejects.toThrow('do not match their SHA-256');

    await sql`delete from config_versions where path = 'macros.cfg'`.execute(db());
    await sql`delete from config_blobs where content = '[gcode_macro PURR]\n'`.execute(db());
    await migrateTo(test.db, AFTER);

    expect(await applied()).toContain(AFTER);
    const bytes = await sql<{ bytes: Buffer }>`select bytes from stored_file_bytes`.execute(db());
    expect(bytes.rows.map((row) => row.bytes.toString('utf8'))).toEqual(['[printer]\n']);
  });

  it('moves back down and up again to the same result', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const mittens = await printer('Mittens');
    await backup(mittens, 'printer.cfg', '[printer]\n');
    await migrateTo(test.db, AFTER);
    const snapshot = async () =>
      (
        await sql`select f.sha256, f.backend, encode(b.bytes, 'hex') as bytes, u.consumer, u.ref_id
          from stored_files f join stored_file_bytes b using (sha256)
          join file_usage u using (sha256) order by u.ref_id`.execute(db())
      ).rows;
    const before = await snapshot();

    await migrateTo(test.db, BEFORE);
    const files = await sql<{ n: number }>`select count(*)::int as n from stored_files`.execute(
      test.db,
    );
    expect(files.rows[0]?.n).toBe(0);
    await migrateTo(test.db, AFTER);

    expect(await snapshot()).toEqual(before);
  });
});
