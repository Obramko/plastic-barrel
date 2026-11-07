import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';
import { DiskBackend } from './disk.ts';

const MARKER = '.plastic-barrel-volume';
const SHA = `abcd${'0'.repeat(60)}`;

let test: TestDatabase;
let dir: string;

beforeEach(async () => {
  test = await createTestDatabase();
  dir = await mkdtemp(join(tmpdir(), 'pb-volume-'));
});

afterEach(async () => {
  await test.drop();
  await rm(dir, { recursive: true, force: true });
});

async function volumeId(): Promise<unknown> {
  const { rows } = await sql<{ value: unknown }>`select value from system_state
    where key = 'files_volume'`.execute(test.db);
  return rows[0]?.value;
}

async function storeOnDisk(): Promise<void> {
  await sql`insert into stored_files (sha256, backend, size_bytes, stored_bytes, media_type, created_at, touched_at)
    values (${SHA}, 'disk', 3, 3, 'image/png', now(), now())`.execute(test.db);
}

describe('DiskBackend.claim', () => {
  it('marks an empty folder as the volume of this farm and accepts it again', async () => {
    const disk = new DiskBackend({ dir });
    await disk.claim(test.db);
    const id = await volumeId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await readFile(join(dir, MARKER), 'utf8')).trim()).toBe(id);
    await storeOnDisk();
    await new DiskBackend({ dir }).claim(test.db);
  });

  it('refuses a folder without the marker while the farm has files on the disk', async () => {
    await storeOnDisk();
    await expect(new DiskBackend({ dir }).claim(test.db)).rejects.toThrow(
      /has no volume marker, but the database lists 1 file on the disk/,
    );
    await expect(readFile(join(dir, MARKER))).rejects.toThrow();
  });

  it('refuses a folder that belongs to another farm', async () => {
    await writeFile(join(dir, MARKER), '00000000-0000-4000-8000-000000000000\n');
    await expect(new DiskBackend({ dir }).claim(test.db)).rejects.toThrow(
      /holds the files of another farm/,
    );
  });
});
