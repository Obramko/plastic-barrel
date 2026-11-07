import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';
import { DATABASE_BACKEND_MAX_BYTES, DatabaseBackend } from './database-backend.ts';
import { FileStorageError } from './errors.ts';

let test: TestDatabase;
let backend: DatabaseBackend;

const LASER_MOUSE = 'c'.repeat(64);
const now = new Date('2026-10-31T10:00:00Z');

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  test = await createTestDatabase();
  backend = new DatabaseBackend(test.db);
});

afterAll(async () => {
  await test.drop();
});

describe('DatabaseBackend', () => {
  it('commits bytes in the transaction of the row, and opens them whole and by range', async () => {
    const staged = await backend.stage(Readable.from([Buffer.from('0123'), Buffer.from('456789')]));
    await test.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('stored_files')
        .values({
          sha256: LASER_MOUSE,
          backend: 'database',
          size_bytes: '10',
          stored_bytes: '10',
          media_type: 'text/plain',
          created_at: now,
          touched_at: now,
        })
        .execute();
      await staged.commit(LASER_MOUSE, trx);
    });

    expect(await backend.has(LASER_MOUSE)).toBe(true);
    expect((await collect(await backend.open(LASER_MOUSE))).toString()).toBe('0123456789');
    expect((await collect(await backend.open(LASER_MOUSE, { start: 2, end: 4 }))).toString()).toBe(
      '234',
    );
  });

  it('commits the same hash again without failing', async () => {
    const staged = await backend.stage(Readable.from([Buffer.from('0123456789')]));
    await test.db.transaction().execute((trx) => staged.commit(LASER_MOUSE, trx));

    expect((await collect(await backend.open(LASER_MOUSE))).toString()).toBe('0123456789');
  });

  it('refuses a file one byte over 16 MiB', async () => {
    const tooBig = Buffer.alloc(DATABASE_BACKEND_MAX_BYTES + 1);
    const failure = await backend.stage(Readable.from([tooBig])).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FileStorageError);
    expect((failure as FileStorageError).code).toBe('file_too_large');
  });

  it('takes a file of exactly 16 MiB', async () => {
    const staged = await backend.stage(Readable.from([Buffer.alloc(DATABASE_BACKEND_MAX_BYTES)]));
    await staged.discard();
  });

  it('rejects with the error of a source that fails midway', async () => {
    const boom = new Error('the cat left the keyboard');
    async function* failing() {
      yield Buffer.from('pu');
      throw boom;
    }

    await expect(backend.stage(Readable.from(failing()))).rejects.toBe(boom);
  });

  it('throws file_missing for absent bytes', async () => {
    const failure = await backend.open('d'.repeat(64)).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FileStorageError);
    expect((failure as FileStorageError).code).toBe('file_missing');
  });

  it('delivers by stream and reports no space figures', async () => {
    expect(backend.delivery(LASER_MOUSE)).toEqual({ kind: 'stream' });
    expect(await backend.space()).toBeNull();
  });

  it('deletes the bytes, after which has is false', async () => {
    await backend.delete(LASER_MOUSE);

    expect(await backend.has(LASER_MOUSE)).toBe(false);
  });
});
