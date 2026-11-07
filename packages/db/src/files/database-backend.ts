import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../database.ts';
import type { ByteRange, Delivery, StagedFile, StorageBackend } from './backend.ts';
import { FileStorageError } from './errors.ts';

/** The largest object the database backend takes: a whole value is read into memory. */
export const DATABASE_BACKEND_MAX_BYTES = 16 * 1024 * 1024;

/** Keeps small files as `bytea` in `stored_file_bytes`. Meant for things such as config backups. */
export class DatabaseBackend implements StorageBackend {
  readonly name = 'database';
  readonly #db: Kysely<Database>;
  readonly #maxBytes: number;

  constructor(db: Kysely<Database>, options: { maxBytes?: number } = {}) {
    this.#db = db;
    this.#maxBytes = options.maxBytes ?? DATABASE_BACKEND_MAX_BYTES;
  }

  get maxFileBytes(): number {
    return this.#maxBytes;
  }

  async stage(source: Readable): Promise<StagedFile> {
    const chunks: Buffer[] = [];
    let size = 0;
    const maxBytes = this.#maxBytes;
    const collector = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > maxBytes) {
          callback(
            new FileStorageError(
              'file_too_large',
              `The database backend takes files up to ${maxBytes} bytes`,
              { limitBytes: maxBytes },
            ),
          );
          return;
        }
        chunks.push(chunk);
        callback();
      },
    });
    await pipeline(source, collector);
    let bytes: Buffer | null = Buffer.concat(chunks);
    return {
      commit: async (sha256, trx) => {
        if (bytes === null) throw new Error('The staged bytes were discarded');
        await trx
          .insertInto('stored_file_bytes')
          .values({ sha256, bytes })
          .onConflict((oc) =>
            oc.column('sha256').doUpdateSet({ bytes: (eb) => eb.ref('excluded.bytes') }),
          )
          .execute();
      },
      read: () => {
        if (bytes === null) throw new Error('The staged bytes were discarded');
        return Readable.from([bytes]);
      },
      discard: async () => {
        bytes = null;
      },
    };
  }

  async has(sha256: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('stored_file_bytes')
      .select('sha256')
      .where('sha256', '=', sha256)
      .executeTakeFirst();
    return row !== undefined;
  }

  async open(sha256: string, range?: ByteRange): Promise<Readable> {
    const query = this.#db.selectFrom('stored_file_bytes').where('sha256', '=', sha256);
    const row =
      range === undefined
        ? await query.select('bytes').executeTakeFirst()
        : await query
            .select(
              sql<Buffer>`substring(bytes from ${range.start + 1}::int for ${range.end - range.start + 1}::int)`.as(
                'bytes',
              ),
            )
            .executeTakeFirst();
    if (row === undefined) {
      throw new FileStorageError('file_missing', 'The file is no longer in the database', {
        sha256,
      });
    }
    return Readable.from([row.bytes]);
  }

  delivery(_sha256: string): Delivery {
    return { kind: 'stream' };
  }

  async delete(sha256: string): Promise<void> {
    await this.#db.deleteFrom('stored_file_bytes').where('sha256', '=', sha256).execute();
  }

  async space(): Promise<null> {
    return null;
  }
}
