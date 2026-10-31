import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../database.ts';
import { DiskBackend } from './disk.ts';
import { FileStorageError } from './errors.ts';

const CAT_SHA = `abcd${'0'.repeat(60)}`;
// The disk backend never touches the transaction.
const NO_TRX = undefined as unknown as Kysely<Database>;

let dir: string;

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function ready(
  options: ConstructorParameters<typeof DiskBackend>[0] extends infer O ? Partial<O> : never = {},
) {
  const backend = new DiskBackend({ dir, ...options });
  await backend.prepare();
  return backend;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pb-disk-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('DiskBackend', () => {
  it('stages and commits bytes to blobs/ab/cd/<sha> and leaves tmp empty', async () => {
    const backend = await ready();
    const staged = await backend.stage(Readable.from([Buffer.from('purr')]));
    await staged.commit(CAT_SHA, NO_TRX);

    expect(await readFile(join(dir, 'blobs', 'ab', 'cd', CAT_SHA), 'utf8')).toBe('purr');
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
    expect(await backend.has(CAT_SHA)).toBe(true);
    expect(backend.blobPath(CAT_SHA)).toBe(join(dir, 'blobs', 'ab', 'cd', CAT_SHA));
  });

  it('makes the new folder entries durable before a commit returns', async () => {
    const synced: string[] = [];
    const backend = await ready({
      syncDir: async (path) => {
        synced.push(path);
      },
    });
    await (await backend.stage(Readable.from([Buffer.from('purr')]))).commit(CAT_SHA, NO_TRX);

    expect(synced).toEqual([
      join(dir, 'blobs', 'ab', 'cd'),
      join(dir, 'blobs', 'ab'),
      join(dir, 'blobs'),
    ]);
  });

  it('reports a full disk found while committing as storage_full', async () => {
    const backend = await ready({
      syncDir: async () => {
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      },
    });
    const staged = await backend.stage(Readable.from([Buffer.from('purr')]));
    await expect(staged.commit(CAT_SHA, NO_TRX)).rejects.toMatchObject({
      name: 'FileStorageError',
      code: 'storage_full',
    });
  });

  it('commits twice for the same hash without failing', async () => {
    const backend = await ready();
    await (await backend.stage(Readable.from([Buffer.from('purr')]))).commit(CAT_SHA, NO_TRX);
    await (await backend.stage(Readable.from([Buffer.from('purr')]))).commit(CAT_SHA, NO_TRX);

    expect((await collect(await backend.open(CAT_SHA))).toString()).toBe('purr');
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });

  it('leaves blobs and tmp empty after a discard', async () => {
    const backend = await ready();
    const staged = await backend.stage(Readable.from([Buffer.from('purr')]));
    expect(await readdir(join(dir, 'tmp'))).toHaveLength(1);
    await staged.discard();

    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
    expect(await readdir(join(dir, 'blobs'))).toEqual([]);
    expect(await backend.has(CAT_SHA)).toBe(false);
  });

  it('rejects with the error of a source that fails midway and removes the temporary file', async () => {
    const backend = await ready();
    const boom = new Error('the cat left the keyboard');
    async function* failing() {
      yield Buffer.from('pu');
      throw boom;
    }

    await expect(backend.stage(Readable.from(failing()))).rejects.toBe(boom);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });

  it('answers storage_full when the write runs out of space, and removes the temporary file', async () => {
    const backend = await ready({
      tempStream: () =>
        new Writable({
          write(_chunk, _encoding, callback) {
            callback(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
          },
        }),
    });

    await expect(backend.stage(Readable.from([Buffer.from('purr')]))).rejects.toMatchObject({
      name: 'FileStorageError',
      code: 'storage_full',
    });
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });

  it('opens a range, both ends included', async () => {
    const backend = await ready();
    await (await backend.stage(Readable.from([Buffer.from('0123456789')]))).commit(CAT_SHA, NO_TRX);

    const part = await collect(await backend.open(CAT_SHA, { start: 2, end: 4 }));
    expect(part.toString()).toBe('234');
  });

  it('throws file_missing when the bytes are not there', async () => {
    const backend = await ready();
    const failure = await backend.open(CAT_SHA).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FileStorageError);
    expect((failure as FileStorageError).code).toBe('file_missing');
  });

  it('deletes bytes and ignores bytes that are already gone', async () => {
    const backend = await ready();
    await (await backend.stage(Readable.from([Buffer.from('purr')]))).commit(CAT_SHA, NO_TRX);

    await backend.delete(CAT_SHA);
    expect(await backend.has(CAT_SHA)).toBe(false);
    await expect(backend.delete(CAT_SHA)).resolves.toBeUndefined();
  });

  it('empties tmp on prepare and keeps blobs', async () => {
    const backend = await ready();
    await (await backend.stage(Readable.from([Buffer.from('purr')]))).commit(CAT_SHA, NO_TRX);
    await writeFile(join(dir, 'tmp', 'stray'), 'left over');
    await mkdir(join(dir, 'tmp', 'stray-folder'));

    await backend.prepare();

    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
    expect(await backend.has(CAT_SHA)).toBe(true);
  });

  it('delivers by stream, or through the proxy when a prefix is set', async () => {
    expect((await ready()).delivery(CAT_SHA)).toEqual({ kind: 'stream' });
    const accel = await ready({ accelPrefix: '/_files/' });
    expect(accel.delivery(CAT_SHA)).toEqual({ kind: 'accel', path: `/_files/ab/cd/${CAT_SHA}` });
  });

  it('reports the space from statfs', async () => {
    const backend = await ready({
      statfs: async () => ({ bavail: 10, blocks: 40, bsize: 4096 }),
    });

    expect(await backend.space()).toEqual({ totalBytes: 40 * 4096, freeBytes: 10 * 4096 });
  });
});
