import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, createTestFiles, type TestDatabase } from '../test-db.ts';
import { DatabaseBackend } from './database-backend.ts';
import { DiskBackend } from './disk.ts';
import { FileStorageError } from './errors.ts';
import type { BackendName, FileKind } from './kind.ts';
import { FILE_GRACE_MS, FileStore, type StoredFile } from './store.ts';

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

  it('tells whether bytes still fit on the disk above the reserve', async () => {
    const { files, remove } = await setup({
      freeBytes: 10 * MiB,
      policy: { reserveBytes: async () => 4 * MiB },
    });
    await expect(files.ensureRoom(6 * MiB)).resolves.toBeUndefined();
    await expect(files.ensureRoom(6 * MiB + 1)).rejects.toMatchObject({
      code: 'storage_full',
      details: { freeBytes: 10 * MiB, neededBytes: 10 * MiB + 1 },
    });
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
      policy: {
        backendFor: async () => null,
        reserveBytes: async () => MiB,
        compressionLevel: async () => null,
        compressibleMediaTypes: [],
      },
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
      policy: {
        backendFor: async () => null,
        reserveBytes: async () => 0,
        compressionLevel: async () => null,
        compressibleMediaTypes: [],
      },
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

  it('runs a step of its owner before each hourly cleanup, and cleans up when the step fails', async () => {
    const { files, remove } = await setup();
    await files.put(from(toy('kept until the step')), catToy);
    clock.advance(FILE_GRACE_MS + 1);
    const steps: string[] = [];
    const errors: unknown[] = [];
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const stop = files.startCleanup((error) => errors.push(error), {
        everyMs: 1000,
        before: async () => {
          steps.push(`before, ${await files.stats().then((stats) => stats.unused)} unused`);
          throw new Error('the cats ate the step');
        },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(async () => expect((await files.stats()).unused).toBe(0));
      stop();
      expect(steps).toEqual(['before, 1 unused']);
      expect(errors).toEqual([new Error('the cats ate the step')]);
    } finally {
      vi.useRealTimers();
    }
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

/** The whole file; damage fails `open` or the stream, depending on where it lies. */
async function whole(files: FileStore, file: StoredFile): Promise<Buffer> {
  return collect(await files.open(file));
}

describe('FileStore compression', () => {
  const big = toy('feather '.repeat(12_800));
  const compressing = {
    policy: {
      compressionLevel: async () => 3,
      compressibleMediaTypes: ['application/x-cat-toy'],
    },
  };

  it('a compressed file keeps the hash and size of its plain bytes', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    expect(file).toMatchObject({ sha256: sha(big), sizeBytes: big.length, zstdLevel: 3 });
    expect(file.storedBytes).toBeLessThan(big.length);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    expect(onDisk.length).toBe(file.storedBytes);
    expect(onDisk.subarray(0, 4).toString('hex')).toBe('28b52ffd');
    expect(await files.stat(file.sha256)).toEqual(file);
    await remove();
  });

  it('a file is stored plain when the policy gives no level', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(big), catToy);
    expect(file).toMatchObject({ storedBytes: big.length, zstdLevel: null });
    await remove();
  });

  it('a file that fits only once compressed is stored', async () => {
    const { files, remove } = await setup({ ...compressing, freeBytes: 50 * 1024 });
    const file = await files.put(from(big), catToy, { expectedBytes: big.length });
    expect(file.storedBytes).toBeLessThan(50 * 1024);
    await remove();
  });

  it('a compressed file over the reserve is refused after staging', async () => {
    const { files, dir, remove } = await setup({ ...compressing, freeBytes: 50 * 1024 });
    await expect(
      files.put(from(Buffer.concat([toy(''), randomBytes(100 * 1024)])), catToy),
    ).rejects.toMatchObject({ code: 'storage_full' });
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('a size limit crossed under compression leaves nothing behind', async () => {
    const { files, dir, remove } = await setup(compressing);
    await expect(files.put(from(big), catToy, { maxBytes: 1000 })).rejects.toMatchObject({
      code: 'file_too_large',
    });
    expect(await listFiles(`${dir}/blobs`)).toEqual([]);
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('a kind that is refused leaves nothing behind', async () => {
    const { files, dir, remove } = await setup(compressing);
    await expect(files.put(from(Buffer.from('WOOF')), catToy)).rejects.toMatchObject({
      code: 'file_type_not_allowed',
    });
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('a source that breaks leaves nothing behind', async () => {
    const { files, dir, remove } = await setup(compressing);
    async function* broken() {
      yield toy('scratching post');
      throw new Error('the cat pulled the cable');
    }
    await expect(files.put(Readable.from(broken()), catToy)).rejects.toThrow('cable');
    expect(await listFiles(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('bytes stored again replace a compressed file', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), 'chewed by the cat');
    await files.put(from(big), catToy);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    expect(onDisk.subarray(0, 4).toString('hex')).toBe('28b52ffd');
    await remove();
  });

  it('bytes stored again replace a compressed file even past the reserve', async () => {
    let reserve = 0;
    const { files, remove } = await setup({
      policy: { ...compressing.policy, reserveBytes: async () => reserve },
    });
    await files.put(from(big), catToy);
    reserve = 2 ** 50;
    await expect(files.put(from(big), catToy)).resolves.toMatchObject({ zstdLevel: 3 });
    await remove();
  });

  it('bytes stored again leave a compressed file alone in another backend', async () => {
    let backend: BackendName = 'disk';
    const { files, disk, remove } = await setup({
      policy: { ...compressing.policy, backendFor: async () => backend },
    });
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), 'chewed by the cat');
    backend = 'database';
    await expect(files.put(from(big), catToy)).resolves.toMatchObject({ backend: 'disk' });
    expect((await readFile(disk.blobPath(file.sha256))).toString()).toBe('chewed by the cat');
    await remove();
  });

  it('open gives the plain bytes of a compressed file', async () => {
    const { files, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('a range of a compressed file equals the range of the plain file', async () => {
    const { files, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    const last = big.length - 1;
    for (const [start, end] of [
      [0, 9],
      [1000, 2000],
      [last - 5, last],
      [70_000, 90_000],
    ] as const) {
      const part = await collect(await files.open(file, { start, end }));
      expect(part.equals(big.subarray(start, end + 1)), `${start}-${end}`).toBe(true);
    }
    await remove();
  });

  it('a row that says compressed over plain bytes reads correctly', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), big);
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('a row that says plain over compressed bytes reads correctly', async () => {
    const { files, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await database.db.updateTable('stored_files').set({ zstd_level: null }).execute();
    const stale = await files.stat(file.sha256);
    expect(stale?.zstdLevel).toBeNull();
    expect((await collect(await files.open(stale ?? file))).equals(big)).toBe(true);
    await remove();
  });

  it('reads a short file and an empty one of a compressible type', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), 'ME');
    expect((await collect(await files.open(file))).toString()).toBe('ME');
    await writeFile(disk.blobPath(file.sha256), '');
    expect((await collect(await files.open(file))).length).toBe(0);
    await remove();
  });

  it('reads a compressed file in the database backend', async () => {
    const { files, remove } = await setup({
      policy: { ...compressing.policy, backendFor: async () => 'database' as const },
    });
    const file = await files.put(from(big), catToy);
    expect(file).toMatchObject({ backend: 'database', zstdLevel: 3 });
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('the database backend limit counts the plain size, so a file can always be unpacked', async () => {
    const { files, remove } = await setup({
      policy: { ...compressing.policy, backendFor: async () => 'database' as const },
    });
    const large = Buffer.concat([toy(''), Buffer.alloc(17 * MiB, 'purr ')]);
    await expect(files.put(from(large), { ...catToy, maxBytes: 32 * MiB })).rejects.toMatchObject({
      code: 'file_too_large',
    });
    await remove();
  });

  it('a flipped byte in a compressed file fails with file_damaged', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    onDisk[onDisk.length >> 1] = (onDisk[onDisk.length >> 1] ?? 0) ^ 0xff;
    await writeFile(disk.blobPath(file.sha256), onDisk);
    await expect(whole(files, file)).rejects.toMatchObject({ code: 'file_damaged' });
    await remove();
  });

  it('damage past the first block fails the stream with file_damaged', async () => {
    const { files, disk, remove } = await setup(compressing);
    const noisy = Buffer.concat([toy(''), randomBytes(600 * 1024)]);
    const file = await files.put(from(noisy), { ...catToy, maxBytes: 2 * MiB });
    const onDisk = await readFile(disk.blobPath(file.sha256));
    const at = onDisk.length - 1000;
    onDisk[at] = (onDisk[at] ?? 0) ^ 0xff;
    await writeFile(disk.blobPath(file.sha256), onDisk);
    const stream = await files.open(file);
    await expect(collect(stream)).rejects.toMatchObject({ code: 'file_damaged' });
    await remove();
  });

  it('a compressed file cut short fails with file_damaged', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    await writeFile(disk.blobPath(file.sha256), onDisk.subarray(0, onDisk.length - 3));
    await expect(whole(files, file)).rejects.toMatchObject({ code: 'file_damaged' });
    await remove();
  });

  it('storing the bytes again repairs a damaged file', async () => {
    const { files, disk, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), Buffer.from('28b52ffd00', 'hex'));
    await expect(files.open(file)).rejects.toMatchObject({ code: 'file_damaged' });
    await files.put(from(big), catToy);
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('a file of another type that starts with the frame magic is not unpacked', async () => {
    const { files, disk, remove } = await setup({
      policy: { ...compressing.policy, compressibleMediaTypes: ['text/x-gcode'] },
    });
    const file = await files.put(from(big), catToy);
    expect((await collect(await files.open(file))).subarray(0, 4).toString('hex')).toBe('28b52ffd');
    expect(file.storedBytes).toBe((await readFile(disk.blobPath(file.sha256))).length);
    await remove();
  });

  describe('delivery behind a proxy', () => {
    async function proxied() {
      const test = await setup(compressing);
      const files = new FileStore({
        db: database.db,
        backends: [new DiskBackend({ dir: test.dir, accelPrefix: '/_files/' })],
        clock,
        policy: {
          backendFor: async () => null,
          reserveBytes: async () => 0,
          ...compressing.policy,
        },
      });
      return { ...test, proxied: files };
    }

    it('a compressed file is sent by the server', async () => {
      const { files, proxied: store, remove } = await proxied();
      const file = await files.put(from(big), catToy);
      expect(await store.delivery(file)).toEqual({ kind: 'stream' });
      await remove();
    });

    it('a row that says plain over a compressed file is not handed to the proxy', async () => {
      const { files, proxied: store, remove } = await proxied();
      const file = await files.put(from(big), catToy);
      expect(await store.delivery({ ...file, zstdLevel: null })).toEqual({ kind: 'stream' });
      await remove();
    });

    it('a plain file still goes to the proxy', async () => {
      const { files, disk, proxied: store, remove } = await proxied();
      const file = await files.put(from(big), catToy);
      await writeFile(disk.blobPath(file.sha256), big);
      expect((await store.delivery(file)).kind).toBe('accel');
      await remove();
    });
  });

  it('stats counts the stored bytes', async () => {
    const { files, remove } = await setup(compressing);
    const file = await files.put(from(big), catToy);
    await use(files, file.sha256);
    const stats = await files.stats();
    expect(stats.backends).toEqual([{ backend: 'disk', files: 1, bytes: file.storedBytes }]);
    expect(stats.consumers).toEqual([{ consumer: 'cat', files: 1, bytes: file.storedBytes }]);
    await remove();
  });
});

describe('FileStore memory', () => {
  it.each([
    ['plain', null],
    ['compressed', 3],
  ])('stays flat for a large upload and a large download, %s', async (_name, level) => {
    const { files, remove } = await setup({
      policy: {
        compressionLevel: async () => level,
        compressibleMediaTypes: ['application/x-cat-toy'],
      },
    });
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
