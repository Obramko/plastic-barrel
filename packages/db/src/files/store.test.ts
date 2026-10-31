import { createHash } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestFiles, type TestDatabase } from '../test-db.ts';
import { DatabaseBackend } from './database-backend.ts';
import { DiskBackend } from './disk.ts';
import { FileStorageError } from './errors.ts';
import type { FileKind } from './kind.ts';
import { FILE_GRACE_MS, FileStore } from './store.ts';

const MiB = 1024 * 1024;

/** A cat toy file starts with `MEOW`. */
const catToy: FileKind = {
  name: 'cat toy',
  maxBytes: MiB,
  headBytes: 4,
  detect: (head) =>
    Buffer.from(head).toString('latin1') === 'MEOW' ? 'application/x-cat-toy' : null,
  defaultBackend: 'disk',
};

const toy = (text: string) => Buffer.from(`MEOW${text}`);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const from = (bytes: Buffer) => Readable.from([bytes]);

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function listFiles(path: string): Promise<string[]> {
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

let database: TestDatabase;
let clock: FakeClock;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

beforeEach(async () => {
  clock = new FakeClock(new Date('2026-10-31T04:00:00Z'));
  await sql`truncate stored_files cascade`.execute(database.db);
});

async function setup(options: Parameters<typeof createTestFiles>[1] = {}) {
  return createTestFiles(database.db, { clock, ...options });
}

async function use(files: FileStore, hash: string, consumer = 'cat', refId = 'mittens') {
  await database.db
    .transaction()
    .execute((trx) => files.attach(trx, { sha256: hash, consumer, refId, role: 'toy' }));
}

async function release(files: FileStore, consumer = 'cat', refId = 'mittens') {
  return database.db.transaction().execute((trx) => files.detach(trx, { consumer, refId }));
}

describe('FileStore.put', () => {
  it('stores the same bytes once and touches them again', async () => {
    const { files, dir, remove } = await setup();
    const first = await files.put(from(toy('feather')), catToy);
    clock.advance(1000);
    const second = await files.put(from(toy('feather')), catToy);
    expect(second.sha256).toBe(sha(toy('feather')));
    expect(second.touchedAt.getTime()).toBe(first.touchedAt.getTime() + 1000);
    expect(second.createdAt).toEqual(first.createdAt);
    expect(second).toMatchObject({
      backend: 'disk',
      sizeBytes: 11,
      mediaType: 'application/x-cat-toy',
    });
    const rows = await database.db.selectFrom('stored_files').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(await listFiles(`${dir}/blobs`)).toEqual([second.sha256]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('keeps one row and one blob for concurrent puts of the same bytes', async () => {
    const { files, dir, remove } = await setup();
    await Promise.all([
      files.put(from(toy('laser mouse')), catToy),
      files.put(from(toy('laser mouse')), catToy),
    ]);
    expect(await database.db.selectFrom('stored_files').selectAll().execute()).toHaveLength(1);
    expect(await listFiles(`${dir}/blobs`)).toHaveLength(1);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('leaves nothing behind when the upload is aborted', async () => {
    const { files, dir, remove } = await setup();
    async function* broken() {
      yield toy('scratching post');
      throw new Error('the cat pulled the cable');
    }
    await expect(files.put(Readable.from(broken()), catToy)).rejects.toThrow('cable');
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    expect(await database.db.selectFrom('stored_files').selectAll().execute()).toEqual([]);
    await remove();
  });

  it('stops a file that crosses the size limit midway and keeps nothing', async () => {
    const { files, dir, remove } = await setup();
    const chunk = Buffer.alloc(64 * 1024, 1);
    async function* big() {
      yield toy('');
      for (let i = 0; i < 32; i++) yield chunk;
    }
    await expect(files.put(Readable.from(big()), catToy)).rejects.toMatchObject({
      code: 'file_too_large',
    });
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    expect(await database.db.selectFrom('stored_files').selectAll().execute()).toEqual([]);
    await remove();
  });

  it('refuses bytes of another kind', async () => {
    const { files, remove } = await setup();
    await expect(files.put(from(Buffer.from('WOOF')), catToy)).rejects.toMatchObject({
      code: 'file_type_not_allowed',
    });
    await remove();
  });

  it('stores into the backend the policy names', async () => {
    const { files, dir, remove } = await setup({ policy: { backendFor: async () => 'database' } });
    const file = await files.put(from(toy('wand')), catToy);
    expect(file.backend).toBe('database');
    const bytes = await database.db.selectFrom('stored_file_bytes').selectAll().execute();
    expect(bytes.map((row) => row.sha256)).toEqual([file.sha256]);
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await collect(await files.open(file))).toEqual(toy('wand'));
    await remove();
  });

  it('leaves existing content where it is when the policy changed', async () => {
    let target: 'disk' | 'database' = 'database';
    const { files, dir, remove } = await setup({ policy: { backendFor: async () => target } });
    await files.put(from(toy('bell')), catToy);
    target = 'disk';
    const again = await files.put(from(toy('bell')), catToy);
    expect(again.backend).toBe('database');
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('repairs a file whose bytes went missing when the same bytes come again', async () => {
    const { files, disk, remove } = await setup();
    const file = await files.put(from(toy('yarn ball')), catToy);
    await rm(disk.blobPath(file.sha256));
    await expect(files.open(file)).rejects.toMatchObject({ code: 'file_missing' });
    await files.put(from(toy('yarn ball')), catToy);
    expect(await collect(await files.open(file))).toEqual(toy('yarn ball'));
    await remove();
  });

  it('refuses a file that would eat into the reserve', async () => {
    const { files, dir, remove } = await setup({
      freeBytes: 10 * MiB,
      policy: { reserveBytes: async () => 10 * MiB },
    });
    const error = await files.put(from(toy('')), catToy).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FileStorageError);
    expect(error).toMatchObject({
      code: 'storage_full',
      details: { freeBytes: 10 * MiB, neededBytes: 4 + 10 * MiB },
    });
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    expect(await database.db.selectFrom('stored_files').selectAll().execute()).toEqual([]);
    await remove();
  });

  it('refuses an announced size over the free space before reading a byte', async () => {
    const { files, remove } = await setup({ freeBytes: MiB });
    let read = false;
    const source = new Readable({
      read() {
        read = true;
        this.push(null);
      },
    });
    await expect(files.put(source, catToy, { expectedBytes: 2 * MiB })).rejects.toMatchObject({
      code: 'storage_full',
    });
    expect(read).toBe(false);
    await remove();
  });

  it('stores the same bytes again on a full disk, since nothing new is written', async () => {
    const { files, dir, remove } = await setup();
    await files.put(from(toy('mouse')), catToy);
    const full = new FileStore({
      db: database.db,
      backends: [
        new DiskBackend({ dir, statfs: async () => ({ bavail: 0, blocks: 1, bsize: 4096 }) }),
        new DatabaseBackend(database.db),
      ],
      clock,
      policy: { backendFor: async () => null, reserveBytes: async () => MiB },
    });
    await expect(full.put(from(toy('mouse')), catToy)).resolves.toMatchObject({ backend: 'disk' });
    await remove();
  });
});

describe('FileStore uses and purging', () => {
  it('purges a released file after the grace, row first and then bytes', async () => {
    const { files, disk, remove } = await setup();
    const file = await files.put(from(toy('feather clip')), catToy);
    await use(files, file.sha256);
    const released = await release(files);
    expect(released).toEqual([file.sha256]);
    expect(await files.purge(released)).toBe(0);
    expect(await files.stat(file.sha256)).not.toBeNull();
    clock.advance(FILE_GRACE_MS + 60_000);
    expect(await files.purge(released)).toBe(1);
    expect(await files.stat(file.sha256)).toBeNull();
    expect(await disk.has(file.sha256)).toBe(false);
    await remove();
  });

  it('reports bytes it cannot delete instead of failing the purge', async () => {
    const { files: plain, disk, remove } = await setup();
    const failures: string[] = [];
    const files = new FileStore({
      db: database.db,
      backends: [disk, new DatabaseBackend(database.db)],
      clock,
      policy: { backendFor: async () => null, reserveBytes: async () => 0 },
      onPurgeError: (_error, sha256) => {
        failures.push(sha256);
      },
    });
    const file = await plain.put(from(toy('feather clip')), catToy);
    await use(files, file.sha256);
    const released = await release(files);
    // A folder where the bytes should be: the disk refuses to delete it.
    await rm(disk.blobPath(file.sha256));
    await mkdir(join(disk.blobPath(file.sha256), 'whisker'), { recursive: true });
    clock.advance(FILE_GRACE_MS + 60_000);

    expect(await files.purge(released)).toBe(1);
    expect(failures).toEqual([file.sha256]);
    expect(await files.stat(file.sha256)).toBeNull();
    await remove();
  });

  it('keeps a file that another use still holds', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(toy('scratching post')), catToy);
    await use(files, file.sha256, 'cat', 'mittens');
    await use(files, file.sha256, 'cat', 'whiskers');
    clock.advance(FILE_GRACE_MS + 1);
    expect(await files.purge(await release(files, 'cat', 'whiskers'))).toBe(0);
    expect(await files.stat(file.sha256)).not.toBeNull();
    expect(await files.purge(await release(files, 'cat', 'mittens'))).toBe(1);
    await remove();
  });

  it('spares a file stored again within the hour and lets the cleanup take it later', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(toy('laser')), catToy);
    await use(files, file.sha256);
    clock.advance(2 * FILE_GRACE_MS);
    await files.put(from(toy('laser')), catToy);
    expect(await files.purge(await release(files))).toBe(0);
    expect(await files.cleanup()).toBe(0);
    clock.advance(FILE_GRACE_MS + 1);
    expect(await files.cleanup()).toBe(1);
    expect(await files.stat(file.sha256)).toBeNull();
    await remove();
  });

  it('removes a stored file nobody ever used in the hourly cleanup', async () => {
    const { files, remove } = await setup();
    await files.put(from(toy('stray')), catToy);
    clock.advance(FILE_GRACE_MS + 1);
    expect(await files.cleanup()).toBe(1);
    await remove();
  });

  it('skips a file that a consumer column points at without a registered use', async () => {
    const { files, remove } = await setup();
    await sql`create table cat_beds (id int primary key, photo text references stored_files on delete restrict)`.execute(
      database.db,
    );
    try {
      const file = await files.put(from(toy('cushion')), catToy);
      await sql`insert into cat_beds values (1, ${file.sha256})`.execute(database.db);
      clock.advance(FILE_GRACE_MS + 1);
      expect(await files.purge([file.sha256])).toBe(0);
      expect(await files.stat(file.sha256)).not.toBeNull();
    } finally {
      await sql`drop table cat_beds`.execute(database.db);
      await remove();
    }
  });

  it('registers the same use once and answers whether a consumer uses a file', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(toy('bell')), catToy);
    await use(files, file.sha256);
    await use(files, file.sha256);
    expect(await database.db.selectFrom('file_usage').selectAll().execute()).toHaveLength(1);
    expect(await files.isUsed(file.sha256, { consumers: ['dog', 'cat'], role: 'toy' })).toBe(true);
    expect(await files.isUsed(file.sha256, { consumers: ['cat'], role: 'photo' })).toBe(false);
    expect(await files.isUsed(file.sha256, { consumers: ['dog'] })).toBe(false);
    await remove();
  });
});

describe('FileStore.stats', () => {
  it('counts files per backend and per consumer, and the unused ones', async () => {
    let target: 'disk' | 'database' = 'disk';
    const { files, remove } = await setup({ policy: { backendFor: async () => target } });
    const wand = await files.put(from(toy('wand')), catToy);
    target = 'database';
    const mouse = await files.put(from(toy('mouse!')), catToy);
    await use(files, wand.sha256, 'cat', 'mittens');
    await use(files, wand.sha256, 'kitten', 'tiny');
    const stats = await files.stats();
    expect(stats.backends).toEqual([
      { backend: 'database', files: 1, bytes: mouse.sizeBytes },
      { backend: 'disk', files: 1, bytes: wand.sizeBytes },
    ]);
    expect(stats.consumers).toEqual([
      { consumer: 'cat', files: 1, bytes: wand.sizeBytes },
      { consumer: 'kitten', files: 1, bytes: wand.sizeBytes },
    ]);
    expect(stats.unused).toBe(1);
    expect(stats.disk?.freeBytes).toBeGreaterThan(0);
    await remove();
  });
});

describe('FileStore memory', () => {
  it('stays flat for a large upload and a large download', async () => {
    const { files, remove } = await setup();
    const big: FileKind = { ...catToy, maxBytes: 512 * MiB };
    const chunk = Buffer.alloc(64 * 1024, 7);
    const used = () => {
      const memory = process.memoryUsage();
      return memory.heapUsed + memory.arrayBuffers;
    };
    const start = used();
    let peak = start;
    async function* upload() {
      yield toy('');
      for (let i = 0; i < 4096; i++) {
        peak = Math.max(peak, used());
        yield chunk;
      }
    }
    const file = await files.put(Readable.from(upload()), big);
    expect(file.sizeBytes).toBe(4 + 256 * MiB);
    // Holding the file would add 256 MiB. Chunks the collector has not taken yet stay well under
    // half of that.
    expect(peak - start, 'upload').toBeLessThan(128 * MiB);

    const before = used();
    let downloadPeak = before;
    let size = 0;
    for await (const part of await files.open(file)) {
      size += (part as Buffer).length;
      downloadPeak = Math.max(downloadPeak, used());
    }
    expect(size).toBe(file.sizeBytes);
    expect(downloadPeak - before, 'download').toBeLessThan(128 * MiB);
    await remove();
  });
});
