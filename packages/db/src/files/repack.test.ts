import { readdir, readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestFiles, type TestDatabase } from '../test-db.ts';
import { DiskBackend } from './disk.ts';
import type { BackendName, FileKind } from './kind.ts';
import { ACCEL_OPEN_MS, FileStore, type RepackTarget } from './store.ts';

const TOY_TYPE = 'application/x-cat-toy';

/** A cat toy file starts with `MEOW`. */
const catToy: FileKind = {
  name: 'cat toy',
  maxBytes: 8 * 1024 * 1024,
  headBytes: 4,
  detect: (head) => (Buffer.from(head).toString('latin1') === 'MEOW' ? TOY_TYPE : null),
  defaultBackend: 'disk',
};

const toy = (text: string) => Buffer.from(`MEOW${text.repeat(40_000)}`);
const big = toy('feather ');
const from = (bytes: Buffer) => Readable.from([bytes]);
const target = (level: number | null): RepackTarget => ({ mediaTypes: [TOY_TYPE], level });
const MAGIC = '28b52ffd';

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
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
  clock = new FakeClock(new Date('2026-11-07T04:00:00Z'));
  await sql`truncate stored_files cascade`.execute(database.db);
});

/** A store whose level for new files and backend a test can change. */
async function setup(options: { freeBytes?: number; reserve?: number } = {}) {
  const state = {
    level: null as number | null,
    backend: 'disk' as BackendName,
    reserve: options.reserve ?? 0,
  };
  const test = await createTestFiles(database.db, {
    clock,
    ...(options.freeBytes === undefined ? {} : { freeBytes: options.freeBytes }),
    policy: {
      backendFor: async () => state.backend,
      reserveBytes: async () => state.reserve,
      compressionLevel: async () => state.level,
      compressibleMediaTypes: [TOY_TYPE],
    },
  });
  return { ...test, state };
}

describe('FileStore.pendingRepack', () => {
  it('counts files whose level differs', async () => {
    const { files, state, remove } = await setup();
    const plain = await files.put(from(toy('feather ')), catToy);
    state.level = 3;
    const three = await files.put(from(toy('laser mouse ')), catToy);
    state.level = 9;
    await files.put(from(toy('scratching post ')), catToy);
    expect(await files.pendingRepack(target(9))).toEqual({
      files: 2,
      bytes: plain.sizeBytes + three.sizeBytes,
      neededBytes: 0,
    });
    expect(await files.pendingRepack({ mediaTypes: ['image/png'], level: 9 })).toEqual({
      files: 0,
      bytes: 0,
      neededBytes: 0,
    });
    await remove();
  });

  it('says what unpacking needs', async () => {
    const { files, state, remove } = await setup();
    state.level = 3;
    const file = await files.put(from(big), catToy);
    expect(await files.pendingRepack(target(null))).toEqual({
      files: 1,
      bytes: file.sizeBytes,
      neededBytes: file.sizeBytes - file.storedBytes,
    });
    await remove();
  });
});

describe('FileStore.repackList', () => {
  it('lists the files out of line with their plain sizes', async () => {
    const { files, state, remove } = await setup();
    const plain = await files.put(from(big), catToy);
    state.level = 3;
    await files.put(from(toy('laser mouse ')), catToy);
    expect(await files.repackList(target(3))).toEqual([
      { sha256: plain.sha256, sizeBytes: plain.sizeBytes },
    ]);
    await remove();
  });
});

describe('FileStore.repack', () => {
  it('compresses a plain file', async () => {
    const { files, disk, remove } = await setup();
    const file = await files.put(from(big), catToy);
    expect(await files.repack(file.sha256, target(3))).toBe('done');
    const row = await files.stat(file.sha256);
    expect(row).toMatchObject({ zstdLevel: 3, sizeBytes: big.length, sha256: file.sha256 });
    expect(row?.storedBytes).toBeLessThan(big.length);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    expect(onDisk.subarray(0, 4).toString('hex')).toBe(MAGIC);
    expect(onDisk.length).toBe(row?.storedBytes);
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('recompresses at another level', async () => {
    const { files, state, remove } = await setup();
    state.level = 1;
    const file = await files.put(from(big), catToy);
    await files.repack(file.sha256, target(9));
    expect(await files.stat(file.sha256)).toMatchObject({ zstdLevel: 9 });
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('unpacks a file', async () => {
    const { files, disk, state, remove } = await setup();
    state.level = 3;
    const file = await files.put(from(big), catToy);
    await files.repack(file.sha256, target(null));
    expect(await files.stat(file.sha256)).toMatchObject({
      zstdLevel: null,
      storedBytes: big.length,
    });
    expect((await readFile(disk.blobPath(file.sha256))).equals(big)).toBe(true);
    await remove();
  });

  it('keeps the time the file was stored', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(big), catToy);
    clock.advance(5000);
    await files.repack(file.sha256, target(3));
    expect((await files.stat(file.sha256))?.touchedAt).toEqual(file.touchedAt);
    await remove();
  });

  it('keeps the file in its backend', async () => {
    const { files, state, remove } = await setup();
    state.backend = 'database';
    const file = await files.put(from(big), catToy);
    state.backend = 'disk';
    await files.repack(file.sha256, target(3));
    expect(await files.stat(file.sha256)).toMatchObject({ backend: 'database', zstdLevel: 3 });
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('leaves a file that does not match its hash', async () => {
    const { files, disk, dir, remove } = await setup();
    const file = await files.put(from(big), catToy);
    await writeFile(disk.blobPath(file.sha256), 'MEOW chewed by the cat');
    await expect(files.repack(file.sha256, target(3))).rejects.toMatchObject({
      code: 'file_damaged',
    });
    expect((await readFile(disk.blobPath(file.sha256))).toString()).toBe('MEOW chewed by the cat');
    expect(await files.stat(file.sha256)).toMatchObject({ zstdLevel: null });
    expect(await readdir(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('leaves a damaged compressed file', async () => {
    const { files, disk, state, dir, remove } = await setup();
    state.level = 3;
    const file = await files.put(from(big), catToy);
    const onDisk = await readFile(disk.blobPath(file.sha256));
    await writeFile(disk.blobPath(file.sha256), onDisk.subarray(0, onDisk.length - 3));
    await expect(files.repack(file.sha256, target(null))).rejects.toMatchObject({
      code: 'file_damaged',
    });
    expect(await files.stat(file.sha256)).toMatchObject({ zstdLevel: 3 });
    expect(await readdir(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('answers gone for a deleted file', async () => {
    const { files, remove } = await setup();
    expect(await files.repack('a'.repeat(64), target(3))).toBe('gone');
    await remove();
  });

  it('a stream opened before a repack keeps reading the old bytes', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(big), catToy);
    const stream = await files.open(file);
    const reader = stream[Symbol.asyncIterator]();
    const first = await reader.next();
    await files.repack(file.sha256, target(3));
    const chunks = [first.value as Buffer];
    for (let next = await reader.next(); !next.done; next = await reader.next()) {
      chunks.push(next.value as Buffer);
    }
    expect(Buffer.concat(chunks).equals(big)).toBe(true);
    await remove();
  });

  it('a row read before a repack still opens the file', async () => {
    const { files, remove } = await setup();
    const file = await files.put(from(big), catToy);
    await files.repack(file.sha256, target(3));
    expect(file.zstdLevel).toBeNull();
    expect((await collect(await files.open(file))).equals(big)).toBe(true);
    await remove();
  });

  it('repack refuses to unpack past the reserve', async () => {
    const { files, disk, state, dir, remove } = await setup({ freeBytes: 50 * 1024 });
    state.level = 3;
    const file = await files.put(from(big), catToy);
    await expect(files.repack(file.sha256, target(null))).rejects.toMatchObject({
      code: 'storage_full',
    });
    const onDisk = await readFile(disk.blobPath(file.sha256));
    expect(onDisk.subarray(0, 4).toString('hex')).toBe(MAGIC);
    expect(await readdir(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('an abort stops the repack and leaves the file whole', async () => {
    const { files, disk, dir, remove } = await setup();
    const file = await files.put(from(big), catToy);
    const controller = new AbortController();
    controller.abort();
    await expect(files.repack(file.sha256, target(3), controller.signal)).rejects.toThrow();
    expect((await readFile(disk.blobPath(file.sha256))).equals(big)).toBe(true);
    expect(await files.stat(file.sha256)).toMatchObject({ zstdLevel: null });
    expect(await readdir(`${dir}/tmp`)).toEqual([]);
    await remove();
  });

  it('repack compresses on a disk that is under its reserve', async () => {
    const { files, state, remove } = await setup();
    const file = await files.put(from(big), catToy);
    state.reserve = 2 ** 50;
    expect(await files.repack(file.sha256, target(3))).toBe('done');
    await remove();
  });
});

describe('FileStore.repack behind a proxy', () => {
  /**
   * A store whose disk hands plain files to a proxy. While a repack waits, the proxy opens the file
   * it was handed last, as a proxy does right after the server's answer.
   */
  async function proxied() {
    const test = await createTestFiles(database.db, { clock });
    const disk = new DiskBackend({ dir: test.dir, accelPrefix: '/_files/' });
    const proxy = { handed: null as string | null, read: null as Buffer | null, waited: 0 };
    const files = new FileStore({
      db: database.db,
      backends: [disk],
      clock,
      policy: {
        backendFor: async () => null,
        reserveBytes: async () => 0,
        compressionLevel: async () => null,
        compressibleMediaTypes: [TOY_TYPE],
      },
      sleep: async (ms) => {
        if (proxy.handed !== null) proxy.read ??= await readFile(disk.blobPath(proxy.handed));
        proxy.waited += ms;
        clock.advance(ms);
      },
    });
    /** The proxy opens the file now, unless it did while the repack waited. */
    const opened = async () => {
      if (proxy.handed !== null) proxy.read ??= await readFile(disk.blobPath(proxy.handed));
      return proxy.read;
    };
    return { files, proxy, opened, remove: test.remove };
  }

  it('waits for the proxy to open a plain file it was just handed before packing it', async () => {
    const { files, proxy, opened, remove } = await proxied();
    const file = await files.put(from(big), catToy);
    expect((await files.delivery(file)).kind).toBe('accel');
    proxy.handed = file.sha256;
    clock.advance(1_000);
    expect(await files.repack(file.sha256, target(3))).toBe('done');
    expect((await opened())?.subarray(0, 4).toString('latin1')).toBe('MEOW');
    expect(proxy.waited).toBe(ACCEL_OPEN_MS - 1_000);
    expect((await files.stat(file.sha256))?.zstdLevel).toBe(3);
    await remove();
  });

  it('packs at once a file the proxy was not handed lately', async () => {
    const { files, proxy, remove } = await proxied();
    const file = await files.put(from(big), catToy);
    expect((await files.delivery(file)).kind).toBe('accel');
    clock.advance(ACCEL_OPEN_MS);
    expect(await files.repack(file.sha256, target(3))).toBe('done');
    expect(proxy.waited).toBe(0);
    await remove();
  });

  it('hands the proxy a plain file it still finds plain while a repack packs it', async () => {
    const { files, proxy, opened, remove } = await proxied();
    const file = await files.put(from(big), catToy);
    proxy.handed = file.sha256;
    const repack = files.repack(file.sha256, target(3));
    // Asked while the repack runs: the proxy must find the bytes the answer promised.
    const delivery = await files.delivery(file);
    await repack;
    if (delivery.kind === 'accel') {
      expect((await opened())?.subarray(0, 4).toString('latin1')).toBe('MEOW');
    }
    expect((await files.stat(file.sha256))?.zstdLevel).toBe(3);
    await remove();
  });
});
