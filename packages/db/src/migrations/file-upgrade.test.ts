import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskBackend } from '../files/disk.ts';
import { refillFromOldPictures } from '../files/old-pictures.ts';
import { migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE_FILES = '0026-builtin-roles';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PICTURE = Buffer.concat([PNG, Buffer.from('cat wand toy')]);
const CONFIG = '[printer]\nkinematics: corexy\n';
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const blob = (dir: string, hash: string) =>
  join(dir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);

let test: TestDatabase | undefined;
let filesDir: string;

beforeEach(async () => {
  filesDir = await mkdtemp(join(tmpdir(), 'pb-file-upgrade-'));
});

afterEach(async () => {
  await test?.drop();
  test = undefined;
  await rm(filesDir, { recursive: true, force: true });
});

function db() {
  if (test === undefined) throw new Error('No test database');
  return test.db;
}

/** A database from before file storage with one printer photo and one configuration backup. */
async function farmBeforeFiles(): Promise<void> {
  test = await createTestDatabase({ migrateTo: BEFORE_FILES });
  await sql`insert into images (id, media_type, bytes) values (${sha(PICTURE)}, 'image/png', ${PICTURE})`.execute(
    db(),
  );
  const { rows } = await sql<{
    id: string;
  }>`insert into printers (name, adapter, base_url, image_id)
    values ('Mittens', 'moonraker', 'http://cat.local', ${sha(PICTURE)}) returning id`.execute(
    db(),
  );
  const printerId = rows[0]?.id as string;
  await sql`insert into config_blobs (printer_id, sha256, content)
    values (${printerId}, ${sha(CONFIG)}, ${CONFIG})`.execute(db());
  await sql`insert into config_versions (printer_id, path, sha256, size_bytes, modified_at, taken_at)
    values (${printerId}, 'printer.cfg', ${sha(CONFIG)}, ${CONFIG.length}, now(), now())`.execute(
    db(),
  );
}

describe('the upgrade to file storage', () => {
  it('moves pictures and backups in one run and keeps the old tables as a copy', async () => {
    await farmBeforeFiles();

    await migrateToLatest(db(), { filesDir });

    expect(await readFile(blob(filesDir, sha(PICTURE)))).toEqual(PICTURE);
    const stored = await sql<{ bytes: Buffer }>`select bytes from stored_file_bytes
      where sha256 = ${sha(CONFIG)}`.execute(db());
    expect(stored.rows[0]?.bytes.toString('utf8')).toBe(CONFIG);
    // The old tables stay, untouched, until a later release has seen every copy.
    const picture = await sql<{ bytes: Buffer }>`select bytes from images`.execute(db());
    expect(picture.rows.map((row) => row.bytes)).toEqual([PICTURE]);
    const config = await sql<{ content: string }>`select content from config_blobs`.execute(db());
    expect(config.rows.map((row) => row.content)).toEqual([CONFIG]);
  });

  it("marks the folder as this farm's volume, so a later start without it stops", async () => {
    await farmBeforeFiles();

    await migrateToLatest(db(), { filesDir });

    const { rows } = await sql<{ value: unknown }>`select value from system_state
      where key = 'files_volume'`.execute(db());
    expect((await readFile(join(filesDir, '.plastic-barrel-volume'), 'utf8')).trim()).toBe(
      rows[0]?.value,
    );
    await new DiskBackend({ dir: filesDir }).claim(db());
    const empty = await mkdtemp(join(tmpdir(), 'pb-file-upgrade-empty-'));
    try {
      await expect(new DiskBackend({ dir: empty }).claim(db())).rejects.toThrow(/no volume marker/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("refuses to move pictures into another farm's volume and changes nothing", async () => {
    await farmBeforeFiles();
    await writeFile(
      join(filesDir, '.plastic-barrel-volume'),
      '00000000-0000-4000-8000-000000000000\n',
    );

    await expect(migrateToLatest(db(), { filesDir })).rejects.toThrow(
      /holds the files of another farm/,
    );
    const { rows } = await sql<{ n: number }>`select count(*)::int as n from images`.execute(db());
    expect(rows[0]?.n).toBe(1);
    await expect(readFile(blob(filesDir, sha(PICTURE)))).rejects.toThrow();
  });

  it('refills pictures missing on the volume from the old table at start', async () => {
    await farmBeforeFiles();
    await migrateToLatest(db(), { filesDir });
    await rm(blob(filesDir, sha(PICTURE)));
    const lost = Buffer.concat([PNG, Buffer.from('laser mouse')]);
    await sql`insert into stored_files (sha256, backend, size_bytes, stored_bytes, media_type, created_at, touched_at)
      values (${sha(lost)}, 'disk', ${lost.length}, ${lost.length}, 'image/png', now(), now())`.execute(
      db(),
    );
    const disk = new DiskBackend({ dir: filesDir });
    await disk.prepare();

    expect(await refillFromOldPictures(db(), disk)).toEqual({ refilled: 1, missing: 1 });

    expect(await readFile(blob(filesDir, sha(PICTURE)))).toEqual(PICTURE);
    expect(await refillFromOldPictures(db(), disk)).toEqual({ refilled: 0, missing: 1 });
  });
});
