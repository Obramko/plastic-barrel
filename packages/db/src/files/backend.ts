import type { Readable } from 'node:stream';
import type { Kysely } from 'kysely';
import type { Database } from '../database.ts';
import type { BackendName } from './kind.ts';

/** A span of a file's bytes, both ends included, as in an HTTP `Range` header. */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * How the bytes of a file can be sent to a client: `stream` means the server reads them through
 * `open`; `accel` means a front proxy sends the file at `path` (an internal location) by itself.
 */
export type Delivery = { kind: 'stream' } | { kind: 'accel'; path: string };

/** Bytes that were received but are not yet part of the store. */
export interface StagedFile {
  /**
   * Makes the bytes permanent under `sha256`. `trx` is the transaction in which the caller has just
   * written the `stored_files` row; a backend that keeps its bytes in the database writes them in it.
   * Committing bytes that are already stored is harmless.
   */
  commit(sha256: string, trx: Kysely<Database>): Promise<void>;
  /** The received bytes, to check them before `commit`. */
  read(): Readable;
  /** Throws the received bytes away. Safe to call after `commit` or more than once. */
  discard(): Promise<void>;
}

/** Where the bytes of stored files live. A backend knows nothing about what the bytes mean. */
export interface StorageBackend {
  readonly name: BackendName;
  /** The largest plain file it takes, so that any file it holds can also be held unpacked. */
  readonly maxFileBytes?: number;
  /**
   * Receives the bytes from `source`, which is already metered (hashed, counted and checked), and
   * holds them until `commit`. If the source fails or the write fails, nothing stays behind and
   * the promise rejects with that error (`storage_full` when the disk is full).
   */
  stage(source: Readable): Promise<StagedFile>;
  /** Whether the bytes of `sha256` are there. */
  has(sha256: string): Promise<boolean>;
  /** The bytes, or the span `range` of them. Throws `file_missing` when the bytes are not there. */
  open(sha256: string, range?: ByteRange): Promise<Readable>;
  delivery(sha256: string): Delivery;
  /** Removes the bytes; removing bytes that are not there is not an error. */
  delete(sha256: string): Promise<void>;
  /** Total and free bytes where the backend can tell, else null. */
  space(): Promise<{ totalBytes: number; freeBytes: number } | null>;
}
