import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestFiles, type TestDatabase } from '../test-db.ts';
import { DatabaseBackend } from './database-backend.ts';
import { DiskBackend } from './disk.ts';
import type { FileKind } from './kind.ts';
import { ACCEL_OPEN_MS, FILE_GRACE_MS, type FileRecipe, FileStore } from './store.ts';

const TOY_TYPE = 'application/x-cat-toy';

/** A cat toy file starts with `MEOW`. */
const catToy: FileKind = {
  name: 'cat toy',
  maxBytes: 1024 * 1024,
  headBytes: 4,
  detect: (head) => (Buffer.from(head).toString('latin1') === 'MEOW' ? TOY_TYPE : null),
  defaultBackend: 'disk',
};

/** Ties a bell with the argument's name to the end of a toy. */
const bell: FileRecipe = (argument) =>
  new Transform({
    transform(chunk, _encoding, done) {
      done(null, chunk);
    },
    flush(done) {
      done(null, Buffer.from(` +bell:${argument}`));
    },
  });

/** The same recipe name, changed: the bell is tied differently, so its bytes differ. */
const changedBell: FileRecipe = (argument) =>
  new Transform({
    transform(chunk, _encoding, done) {
      done(null, chunk);
    },
    flush(done) {
      done(null, Buffer.from(` +BELL:${argument}`));
    },
  });

const toy = (text: string) => Buffer.from(`MEOW${text}`);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const from = (bytes: Buffer) => Readable.from([bytes]);

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function blobs(dir: string): Promise<string[]> {
  const entries = await readdir(`${dir}/blobs`, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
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
  clock = new FakeClock(new Date('2026-12-05T04:00:00Z'));
  await sql`truncate stored_files cascade`.execute(database.db);
});

async function setup(
  options: { recipes?: Record<string, FileRecipe>; compress?: boolean; database?: boolean } = {},
) {
  return createTestFiles(database.db, {
    clock,
    recipes: options.recipes ?? { 'bell-1': bell },
    policy: {
      compressibleMediaTypes: [TOY_TYPE],
      compressionLevel: async () => (options.compress === true ? 3 : null),
      ...(options.database === true ? { backendFor: async () => 'database' as const } : {}),
    },
  });
}

async function use(files: FileStore, hash: string, refId: string) {
  await database.db
    .transaction()
    .execute((trx) => files.attach(trx, { sha256: hash, consumer: 'cat', refId, role: 'toy' }));
}

async function release(files: FileStore, refId: string) {
  return database.db.transaction().execute((trx) => files.detach(trx, { consumer: 'cat', refId }));
}

const belled = (text: string, argument: string) => Buffer.from(`MEOW${text} +bell:${argument}`);

describe('FileStore.build', () => {
  it('records the built bytes without keeping them, and builds them when opened', async () => {
    const { files, dir, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    const expected = belled('feather wand', 'mittens');
    expect(built).toMatchObject({
      sha256: sha(expected),
      backend: 'built',
      sizeBytes: expected.length,
      storedBytes: 0,
      zstdLevel: null,
      mediaType: TOY_TYPE,
    });
    expect(await files.stat(built.sha256)).toMatchObject({ backend: 'built', storedBytes: 0 });
    expect(await blobs(dir)).toEqual([wand.sha256]);
    expect(await collect(await files.open(built))).toEqual(expected);
    expect(await collect(await files.open(built, { start: 4, end: 9 }))).toEqual(
      expected.subarray(4, 10),
    );
    expect(await files.delivery(built)).toEqual({ kind: 'stream' });
    await remove();
  });

  it('builds from a compressed source', async () => {
    const { files, remove } = await setup({ compress: true });
    const wand = await files.put(from(toy('laser mouse')), catToy);
    expect(wand.zstdLevel).toBe(3);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'tom' }, catToy);
    expect(await collect(await files.open(built))).toEqual(belled('laser mouse', 'tom'));
    await remove();
  });

  it('touches a built file built again', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const first = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    clock.advance(1000);
    const again = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    expect(again.sha256).toBe(first.sha256);
    expect(again.touchedAt.getTime()).toBe(first.touchedAt.getTime() + 1000);
    expect(await database.db.selectFrom('built_files').selectAll().execute()).toHaveLength(1);
    await remove();
  });

  it('leaves bytes already stored as they are', async () => {
    const { files, dir, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const kept = await files.put(from(belled('feather wand', 'mittens')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    expect(built).toMatchObject({ sha256: kept.sha256, backend: 'disk' });
    expect(await blobs(dir)).toEqual([wand.sha256, kept.sha256].sort());
    await remove();
  });

  it('refuses a recipe it does not know', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    await expect(
      files.build(wand, { recipe: 'collar-1', argument: 'mittens' }, catToy),
    ).rejects.toThrow(/collar-1/);
    await remove();
  });

  it('refuses built bytes of another kind or over the limit', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    await expect(
      files.build(wand, { recipe: 'bell-1', argument: 'x' }, catToy, { maxBytes: 10 }),
    ).rejects.toMatchObject({ code: 'file_too_large' });
    expect(await database.db.selectFrom('built_files').selectAll().execute()).toEqual([]);
    await remove();
  });

  it('fails with file_damaged when the recipe no longer gives the recorded bytes', async () => {
    const { files, disk, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    const changed = new FileStore({
      db: database.db,
      backends: [disk, new DatabaseBackend(database.db)],
      clock,
      recipes: { 'bell-1': changedBell },
      policy: {
        backendFor: async () => null,
        reserveBytes: async () => 0,
        compressionLevel: async () => null,
        compressibleMediaTypes: [],
      },
    });
    await expect(collect(await changed.open(built))).rejects.toMatchObject({
      code: 'file_damaged',
    });
    await remove();
  });

  it('fails with file_missing when the source bytes are gone', async () => {
    const { files, disk, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    await disk.delete(wand.sha256);
    await expect(files.open(built)).rejects.toMatchObject({ code: 'file_missing' });
    await expect(files.delivery(built)).rejects.toMatchObject({ code: 'file_missing' });
    await remove();
  });

  it('stores the bytes when they come again while the source is gone', async () => {
    const { files, disk, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    await disk.delete(wand.sha256);
    const stored = await files.put(from(belled('feather wand', 'mittens')), catToy);
    expect(stored).toMatchObject({ sha256: built.sha256, backend: 'disk' });
    expect(await database.db.selectFrom('built_files').selectAll().execute()).toEqual([]);
    expect(await collect(await files.open(stored))).toEqual(belled('feather wand', 'mittens'));
    await remove();
  });
});

describe('FileStore built files and purging', () => {
  it('keeps the source while a built file needs it, and purges both once neither is used', async () => {
    const { files, dir, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    await use(files, wand.sha256, 'original');
    await use(files, built.sha256, 'marked');
    clock.advance(FILE_GRACE_MS + 1);

    expect(await files.purge(await release(files, 'original'))).toBe(0);
    expect(await files.stat(wand.sha256)).not.toBeNull();

    expect(await files.purge(await release(files, 'marked'))).toBe(2);
    expect(await files.stat(wand.sha256)).toBeNull();
    expect(await files.stat(built.sha256)).toBeNull();
    expect(await blobs(dir)).toEqual([]);
    await remove();
  });

  it('leaves a source another use holds when its built file goes', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    await use(files, wand.sha256, 'original');
    await use(files, built.sha256, 'marked');
    clock.advance(FILE_GRACE_MS + 1);
    expect(await files.purge(await release(files, 'marked'))).toBe(1);
    expect(await files.stat(wand.sha256)).not.toBeNull();
    await remove();
  });

  it('the hourly cleanup takes an unused built file and then its source', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    clock.advance(FILE_GRACE_MS + 1);
    expect(await files.cleanup()).toBe(2);
    expect(await database.db.selectFrom('stored_files').selectAll().execute()).toEqual([]);
    await remove();
  });
});

describe('FileStore built files elsewhere', () => {
  it('repack leaves built files alone', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    const target = { mediaTypes: [TOY_TYPE], level: 3 };
    expect(await files.repackList(target)).toEqual([
      { sha256: wand.sha256, sizeBytes: wand.sizeBytes },
    ]);
    expect((await files.pendingRepack(target)).files).toBe(1);
    expect(await files.repack(built.sha256, target)).toBe('done');
    expect(await files.stat(built.sha256)).toMatchObject({ backend: 'built', zstdLevel: null });
    await remove();
  });

  it('stats leave built files out of the backends', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    await use(files, built.sha256, 'marked');
    const stats = await files.stats();
    expect(stats.backends).toEqual([{ backend: 'disk', files: 1, bytes: wand.sizeBytes }]);
    expect(stats.consumers).toEqual([{ consumer: 'cat', files: 1, bytes: 0 }]);
    await remove();
  });
});

describe('FileStore.share', () => {
  it('turns a stored copy into a built file when the recipe gives the same bytes', async () => {
    const { files, dir, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const copy = await files.put(from(belled('feather wand', 'mittens')), catToy);
    expect(await files.share(copy.sha256, wand, { recipe: 'bell-1', argument: 'mittens' })).toBe(
      'built',
    );
    expect(await files.stat(copy.sha256)).toMatchObject({
      backend: 'built',
      storedBytes: 0,
      sizeBytes: copy.sizeBytes,
    });
    expect(await blobs(dir)).toEqual([wand.sha256]);
    expect(await collect(await files.open(copy))).toEqual(belled('feather wand', 'mittens'));
    await remove();
  });

  it('turns a compressed copy in the database into a built file', async () => {
    const { files, remove } = await setup({ compress: true, database: true });
    const wand = await files.put(from(toy('feather wand')), catToy);
    const copy = await files.put(from(belled('feather wand', 'mittens')), catToy);
    expect(copy).toMatchObject({ backend: 'database', zstdLevel: 3 });
    expect(await files.share(copy.sha256, wand, { recipe: 'bell-1', argument: 'mittens' })).toBe(
      'built',
    );
    expect(await database.db.selectFrom('stored_file_bytes').select('sha256').execute()).toEqual([
      { sha256: wand.sha256 },
    ]);
    expect(await collect(await files.open(copy))).toEqual(belled('feather wand', 'mittens'));
    await remove();
  });

  it('keeps a copy the recipe does not give', async () => {
    const { files, dir, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const copy = await files.put(from(belled('feather wand', 'tom')), catToy);
    expect(await files.share(copy.sha256, wand, { recipe: 'bell-1', argument: 'mittens' })).toBe(
      'differs',
    );
    expect(await files.stat(copy.sha256)).toMatchObject({ backend: 'disk' });
    expect(await blobs(dir)).toEqual([wand.sha256, copy.sha256].sort());
    await remove();
  });

  it('answers built for a file that is built already, and gone for one that went', async () => {
    const { files, remove } = await setup();
    const wand = await files.put(from(toy('feather wand')), catToy);
    const built = await files.build(wand, { recipe: 'bell-1', argument: 'mittens' }, catToy);
    const how = { recipe: 'bell-1', argument: 'mittens' };
    expect(await files.share(built.sha256, wand, how)).toBe('built');
    expect(await files.share('a'.repeat(64), wand, how)).toBe('gone');
    await remove();
  });
});

describe('FileStore.share behind a proxy', () => {
  it('waits for the proxy to open a copy it was just handed before deleting its bytes', async () => {
    const test = await createTestFiles(database.db, { clock });
    const disk = new DiskBackend({ dir: test.dir, accelPrefix: '/_files/' });
    let handed: string | null = null;
    let read: Buffer | null = null;
    let waited = 0;
    const files = new FileStore({
      db: database.db,
      backends: [disk],
      clock,
      recipes: { 'bell-1': bell },
      policy: {
        backendFor: async () => null,
        reserveBytes: async () => 0,
        compressionLevel: async () => null,
        compressibleMediaTypes: [TOY_TYPE],
      },
      sleep: async (ms) => {
        if (handed !== null) read ??= await readFile(disk.blobPath(handed));
        waited += ms;
        clock.advance(ms);
      },
    });
    const wand = await files.put(from(toy('feather wand')), catToy);
    const copy = await files.put(from(belled('feather wand', 'mittens')), catToy);
    expect((await files.delivery(copy)).kind).toBe('accel');
    handed = copy.sha256;
    clock.advance(1_000);
    expect(await files.share(copy.sha256, wand, { recipe: 'bell-1', argument: 'mittens' })).toBe(
      'built',
    );
    expect(read).toEqual(belled('feather wand', 'mittens'));
    expect(waited).toBe(ACCEL_OPEN_MS - 1_000);
    await test.remove();
  });
});
