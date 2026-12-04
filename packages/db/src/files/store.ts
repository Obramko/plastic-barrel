import { createHash } from 'node:crypto';
import {
  addAbortSignal,
  type Readable,
  Transform,
  type TransformCallback,
  Writable,
} from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import type { Clock } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../database.ts';
import type { ByteRange, Delivery, StagedFile, StorageBackend } from './backend.ts';
import {
  ByteCounter,
  chained,
  isZstdFrame,
  packStream,
  plainStream,
  sliceStream,
} from './compression.ts';
import { FileStorageError } from './errors.ts';
import type { BackendName, FileKind } from './kind.ts';
import { KeyedLock } from './lock.ts';
import { FileMeter, type Metered } from './meter.ts';

/**
 * How long a stored file with no use is kept (spec 5). Storing a file and registering its use are
 * two steps; a file stored within this time is not purged, so the second step still finds it.
 */
export const FILE_GRACE_MS = 3_600_000;

/** The backend of a stored file whose bytes are made from another file when it is read. */
export const BUILT = 'built';

/**
 * Makes the bytes of a file from another file's plain bytes (12.4bm). A recipe must give the same
 * bytes for good: a built file is checked against the hash it was stored with, so a recipe whose
 * output changes takes a new name and the old one stays.
 */
export type FileRecipe = (argument: string) => Transform;

/** How a built file is made: a recipe by name and what it needs besides the source. */
export interface Recipe {
  recipe: string;
  argument: string;
}
/**
 * How long a proxy may take to open a file the server handed it (F116). A proxy opens the file as
 * soon as the server's answer reaches it; until then, packing the plain bytes on that path would
 * hand it compressed ones.
 */
export const ACCEL_OPEN_MS = 10_000;

/** A stored content as the database knows it. */
export interface StoredFile {
  sha256: string;
  /** `built` keeps no bytes: they are made from another stored file when the file is read. */
  backend: BackendName | typeof BUILT;
  /** The size of the plain file; `sha256` is its hash too. */
  sizeBytes: number;
  /** The size of the bytes the backend holds. */
  storedBytes: number;
  /** The zstd level of the bytes; null for a plain file. Only statistics and repack read it. */
  zstdLevel: number | null;
  mediaType: string;
  createdAt: Date;
  touchedAt: Date;
}

/** One use of a file: a row of some feature that holds the file in a role. */
export interface FileUse {
  sha256: string;
  consumer: string;
  refId: string;
  role: string;
}

/** The uses to release: of one consumer, for one row or several, in one role or all of them. */
export interface UseFilter {
  consumer: string;
  refId: string | readonly string[];
  role?: string;
}

/** What the farm decided about storing: where new files go, and how much disk to leave free. */
export interface FilePolicy {
  /** The backend for new files of the kind; null keeps the kind's default. */
  backendFor(kind: FileKind): Promise<BackendName | null>;
  /** Free bytes the disk keeps; a new file that would leave less is refused. */
  reserveBytes(): Promise<number>;
  /** The zstd level for new files of the kind; null stores them plain. */
  compressionLevel(kind: FileKind): Promise<number | null>;
  /** The media types whose stored bytes can be a zstd frame. */
  readonly compressibleMediaTypes: readonly string[];
}

/** The form stored files of some media types should have: a zstd level, or null for plain. */
export interface RepackTarget {
  mediaTypes: readonly string[];
  level: number | null;
}

/** Numbers for the health page (spec 8). A file used by two consumers counts for both. */
export interface FileStats {
  disk: { totalBytes: number; freeBytes: number } | null;
  backends: Array<{ backend: BackendName; files: number; bytes: number }>;
  consumers: Array<{ consumer: string; files: number; bytes: number }>;
  /** Stored files that nothing uses; the hourly cleanup removes them after the grace. */
  unused: number;
}

type FileRow = {
  sha256: string;
  backend: BackendName | typeof BUILT;
  size_bytes: string;
  stored_bytes: string;
  zstd_level: number | null;
  media_type: string;
  created_at: Date;
  touched_at: Date;
};

function toFile(row: FileRow): StoredFile {
  return {
    sha256: row.sha256,
    backend: row.backend,
    sizeBytes: Number(row.size_bytes),
    storedBytes: Number(row.stored_bytes),
    zstdLevel: row.zstd_level,
    mediaType: row.media_type,
    createdAt: row.created_at,
    touchedAt: row.touched_at,
  };
}

/**
 * A consumer column still points at the file: PostgreSQL's foreign key violation, or its restrict
 * violation for a key declared `on delete restrict`.
 */
function isStillReferenced(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '23503' || code === '23001';
}

/**
 * The file storage layer (file storage design): files stored once by the SHA-256 of their bytes in
 * a backend, the uses that keep them, and their removal when no use is left. It knows nothing about
 * the features that use it; they pass their names as strings and own their routes and permissions.
 */
export class FileStore {
  readonly #db: Kysely<Database>;
  readonly #backends: Map<BackendName, StorageBackend>;
  readonly #clock: Clock;
  readonly #policy: FilePolicy;
  readonly #onPurgeError: ((error: unknown, sha256: string) => void) | null;
  readonly #recipes: ReadonlyMap<string, FileRecipe>;
  readonly #lock = new KeyedLock();
  /** Keeps handing a file to the proxy and replacing its bytes apart, by hash. */
  readonly #gate = new KeyedLock();
  /** When each plain file was last handed to the proxy, by hash, in clock milliseconds. */
  readonly #handedOut = new Map<string, number>();
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(deps: {
    db: Kysely<Database>;
    backends: StorageBackend[];
    clock: Clock;
    policy: FilePolicy;
    /**
     * Hears of bytes that `purge` could not delete after their row went. The request that released
     * the file has already committed, so this is reported instead of failing it; the bytes stay
     * until the same content is stored again. Without it the purge throws.
     */
    onPurgeError?: (error: unknown, sha256: string) => void;
    /** The recipes built files may name (12.4bm), by name. */
    recipes?: Readonly<Record<string, FileRecipe>>;
    /** Waits so long; a test passes one that moves its clock. */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  }) {
    this.#db = deps.db;
    this.#backends = new Map(deps.backends.map((backend) => [backend.name, backend]));
    this.#clock = deps.clock;
    this.#policy = deps.policy;
    this.#onPurgeError = deps.onPurgeError ?? null;
    this.#recipes = new Map(Object.entries(deps.recipes ?? {}));
    this.#sleep = deps.sleep ?? ((ms, signal) => wait(ms, undefined, { signal }));
  }

  /**
   * Stores the bytes of `source` as a file of `kind` and returns it (spec 4). The stream is checked
   * against the kind's size and signature while it arrives; nothing is kept when a check fails. The
   * same bytes stored before are not written again, wherever they are, unless they went missing.
   * `maxBytes` raises or lowers the kind's limit; `expectedBytes`, when the size is known up front,
   * lets a full disk refuse the file before a byte is read.
   */
  async put(
    source: Readable,
    kind: FileKind,
    options: { maxBytes?: number; expectedBytes?: number } = {},
  ): Promise<StoredFile> {
    const target = this.#backend((await this.#policy.backendFor(kind)) ?? kind.defaultBackend);
    const level = await this.#policy.compressionLevel(kind);
    // The declared size says little about what a compressed file will take.
    if (options.expectedBytes !== undefined && level === null) {
      await this.#checkSpace(target, options.expectedBytes);
    }
    const limit = Math.min(options.maxBytes ?? kind.maxBytes, target.maxFileBytes ?? Infinity);
    const meter = new FileMeter(kind, limit);
    source.on('error', (error) => meter.destroy(error));
    const counter = new ByteCounter();
    const metered = source.pipe(meter);
    const staged = await target.stage(
      level === null ? metered : chained(metered, packStream(level), counter),
    );
    try {
      const file = meter.result;
      const stored = { bytes: level === null ? file.size : counter.bytes, level };
      return await this.#lock.run(file.sha256, () => this.#settle(target, staged, file, stored));
    } finally {
      // Committed bytes are no longer staged, so this only removes what was not used.
      await staged.discard();
    }
  }

  /** Writes staged bytes unless the content is stored already; runs under the hash's lock. */
  async #settle(
    target: StorageBackend,
    staged: StagedFile,
    file: Metered,
    stored: { bytes: number; level: number | null },
  ): Promise<StoredFile> {
    const now = this.#clock.now();
    const existing = await this.stat(file.sha256);
    const present = existing !== null && (await this.#present(existing));
    // Stored bytes are checked only when read, so bytes that passed the meter may repair a
    // compressed file that went bad; that takes its own backend, as a file does not move.
    const replacing = present && existing.zstdLevel !== null && existing.backend === target.name;
    if (present && !replacing) {
      await this.#db
        .updateTable('stored_files')
        .set({ touched_at: now })
        .where('sha256', '=', file.sha256)
        .execute();
      return { ...existing, touchedAt: now };
    }
    // New content, or a row whose bytes went missing: the bytes go where new files of the kind go.
    if (!replacing) await this.#checkSpace(target, stored.bytes);
    const values = {
      backend: target.name,
      size_bytes: file.size,
      stored_bytes: stored.bytes,
      zstd_level: stored.level,
      media_type: file.mediaType,
      touched_at: now,
    };
    await this.#db.transaction().execute(async (trx) => {
      await trx
        .insertInto('stored_files')
        .values({ sha256: file.sha256, created_at: now, ...values })
        .onConflict((oc) => oc.column('sha256').doUpdateSet(values))
        .execute();
      // A built file whose source went holds the bytes themselves from now on.
      await trx.deleteFrom('built_files').where('sha256', '=', file.sha256).execute();
      await staged.commit(file.sha256, trx);
    });
    return {
      sha256: file.sha256,
      backend: target.name,
      sizeBytes: file.size,
      storedBytes: stored.bytes,
      zstdLevel: stored.level,
      mediaType: file.mediaType,
      createdAt: existing?.createdAt ?? now,
      touchedAt: now,
    };
  }

  /**
   * Stores a file whose bytes are made from `source` by a recipe and not kept (12.4bm): the row has
   * the hash, size and type of the made bytes, checked against `kind` as `put` checks them, and
   * `open` makes them again each time. The source stays while the built file exists. The same
   * bytes stored before stay as they are, kept or built.
   */
  async build(
    source: StoredFile,
    how: Recipe,
    kind: FileKind,
    options: { maxBytes?: number } = {},
  ): Promise<StoredFile> {
    const meter = new FileMeter(kind, options.maxBytes ?? kind.maxBytes);
    await pipeline(await this.#make(source, how), meter, sink());
    const file = meter.result;
    return this.#lock.run(file.sha256, async () => {
      const now = this.#clock.now();
      const existing = await this.stat(file.sha256);
      if (existing !== null && (await this.#present(existing))) {
        await this.#db
          .updateTable('stored_files')
          .set({ touched_at: now })
          .where('sha256', '=', file.sha256)
          .execute();
        return { ...existing, touchedAt: now };
      }
      const values = {
        backend: BUILT,
        size_bytes: file.size,
        stored_bytes: 0,
        zstd_level: null,
        media_type: file.mediaType,
        touched_at: now,
      } as const;
      await this.#db.transaction().execute(async (trx) => {
        await trx
          .insertInto('stored_files')
          .values({ sha256: file.sha256, created_at: now, ...values })
          .onConflict((oc) => oc.column('sha256').doUpdateSet(values))
          .execute();
        await this.#recordRecipe(trx, file.sha256, source.sha256, how);
      });
      return {
        sha256: file.sha256,
        backend: BUILT,
        sizeBytes: file.size,
        storedBytes: 0,
        zstdLevel: null,
        mediaType: file.mediaType,
        createdAt: existing?.createdAt ?? now,
        touchedAt: now,
      };
    });
  }

  /**
   * Turns a stored file into one built from `source` when the recipe gives exactly its bytes, and
   * deletes the bytes it kept (12.4bm). Answers `built` when the file is built now, `differs` when
   * the recipe gives other bytes (the file stays as it was) and `gone` when there is no such file.
   * Throws as `open` does when the source cannot be read.
   */
  share(sha256: string, source: StoredFile, how: Recipe): Promise<'built' | 'differs' | 'gone'> {
    return this.#lock.run(sha256, async () => {
      const file = await this.stat(sha256);
      if (file === null) return 'gone';
      if (file.backend === BUILT) return 'built';
      const hash = createHash('sha256');
      const counter = new ByteCounter();
      await pipeline(await this.#make(source, how), counter, sink(hash));
      if (counter.bytes !== file.sizeBytes || hash.digest('hex') !== sha256) return 'differs';
      const kept = this.#backend(file.backend);
      // As a repack: the bytes go only after the proxy had time to open what it was handed (F116).
      await this.#gate.run(sha256, async () => {
        await this.#proxyOpened(sha256, undefined);
        await this.#db.transaction().execute(async (trx) => {
          await this.#recordRecipe(trx, sha256, source.sha256, how);
          await trx
            .updateTable('stored_files')
            .set({ backend: BUILT, stored_bytes: 0, zstd_level: null })
            .where('sha256', '=', sha256)
            .execute();
        });
        // As in a purge: the row says built already, so bytes left by a failure here are harmless.
        try {
          await kept.delete(sha256);
        } catch (error) {
          if (this.#onPurgeError === null) throw error;
          this.#onPurgeError(error, sha256);
        }
      });
      return 'built';
    });
  }

  async #recordRecipe(
    trx: Kysely<Database>,
    sha256: string,
    source: string,
    how: Recipe,
  ): Promise<void> {
    const values = { source_sha256: source, recipe: how.recipe, argument: how.argument };
    await trx
      .insertInto('built_files')
      .values({ sha256, ...values })
      .onConflict((oc) => oc.column('sha256').doUpdateSet(values))
      .execute();
  }

  /** The plain bytes of `source` through the recipe. */
  async #make(source: StoredFile, how: Recipe): Promise<Readable> {
    const recipe = this.#recipes.get(how.recipe);
    if (recipe === undefined) throw new Error(`No file recipe named ${how.recipe}`);
    return chained(await this.open(source), recipe(how.argument));
  }

  /** How the built file of `sha256` is made, and its source; null when either is gone. */
  async #howBuilt(sha256: string): Promise<{ source: StoredFile; how: Recipe } | null> {
    const row = await this.#db
      .selectFrom('built_files')
      .select(['source_sha256', 'recipe', 'argument'])
      .where('sha256', '=', sha256)
      .executeTakeFirst();
    if (row === undefined) return null;
    const source = await this.stat(row.source_sha256);
    return source === null ? null : { source, how: { recipe: row.recipe, argument: row.argument } };
  }

  /** Whether the bytes of the file can be read: kept by its backend, or its source's are. */
  async #present(file: StoredFile): Promise<boolean> {
    if (file.backend !== BUILT) return this.#backend(file.backend).has(file.sha256);
    const built = await this.#howBuilt(file.sha256);
    return built !== null && (await this.#present(built.source));
  }

  async #openBuilt(sha256: string, range: ByteRange | undefined): Promise<Readable> {
    const built = await this.#howBuilt(sha256);
    if (built === null) {
      throw new FileStorageError('file_missing', 'The file it is built from is gone', { sha256 });
    }
    const made = chained(await this.#make(built.source, built.how), new HashCheck(sha256));
    return range === undefined ? made : chained(made, sliceStream(range));
  }

  /**
   * Throws `storage_full` when `bytes` more on the disk would drop its free space below the farm's
   * reserve; for bytes staged outside the store, such as an upload arriving in parts.
   */
  async ensureRoom(bytes: number): Promise<void> {
    await this.#checkSpace(this.#backend('disk'), bytes);
  }

  /** Refuses `bytes` more on a backend whose free space would drop below the farm's reserve. */
  async #checkSpace(backend: StorageBackend, bytes: number): Promise<void> {
    const space = await backend.space();
    if (space === null) return;
    const reserve = await this.#policy.reserveBytes();
    if (space.freeBytes - bytes < reserve) {
      throw new FileStorageError(
        'storage_full',
        `Not enough free space: ${space.freeBytes} bytes free, ${bytes + reserve} needed with the reserve`,
        { freeBytes: space.freeBytes, neededBytes: bytes + reserve },
      );
    }
  }

  #backend(name: BackendName): StorageBackend {
    const backend = this.#backends.get(name);
    if (backend === undefined) throw new Error(`No file backend named ${name}`);
    return backend;
  }

  async stat(sha256: string): Promise<StoredFile | null> {
    const row = await this.#db
      .selectFrom('stored_files')
      .selectAll()
      .where('sha256', '=', sha256)
      .executeTakeFirst();
    return row === undefined ? null : toFile(row);
  }

  /** Whether one of `consumers` uses the file, in `role` when one is given. */
  async isUsed(
    sha256: string,
    filter: { consumers: readonly string[]; role?: string },
  ): Promise<boolean> {
    if (filter.consumers.length === 0) return false;
    let query = this.#db
      .selectFrom('file_usage')
      .select('sha256')
      .where('sha256', '=', sha256)
      .where('consumer', 'in', filter.consumers);
    if (filter.role !== undefined) query = query.where('role', '=', filter.role);
    return (await query.executeTakeFirst()) !== undefined;
  }

  /**
   * The plain bytes of the file, or of one range of them. The bytes themselves say whether they are
   * compressed, because the caller's row may be older than a repack. Throws `file_missing` when they
   * are gone; the stream fails with `file_damaged` when a compressed file went bad.
   */
  async open(file: StoredFile, range?: ByteRange): Promise<Readable> {
    if (file.backend === BUILT) return this.#openBuilt(file.sha256, range);
    try {
      const backend = this.#backend(file.backend);
      if (!this.#compressible(file)) return await backend.open(file.sha256, range);
      const plain = await plainStream(await backend.open(file.sha256), file.sha256);
      return range === undefined ? plain : chained(plain, sliceStream(range));
    } catch (error) {
      // The caller's row may be older than `share`, which deleted the bytes it kept.
      if (!(error instanceof FileStorageError && error.code === 'file_missing')) throw error;
      const now = await this.stat(file.sha256);
      if (now?.backend !== BUILT) throw error;
      return this.#openBuilt(file.sha256, range);
    }
  }

  #compressible(file: StoredFile): boolean {
    return this.#policy.compressibleMediaTypes.includes(file.mediaType);
  }

  /**
   * How the bytes of the file can be sent: by the server, or by a proxy in front of it. Throws
   * `file_missing` before handing the proxy a file that is gone, since the proxy would answer with
   * its own 404 page. A compressed file is sent by the server, since a proxy cannot unpack it.
   * While a repack replaces the file's bytes this waits for it, so the answer fits what the proxy
   * finds (F116).
   */
  async delivery(file: StoredFile): Promise<Delivery> {
    if (file.backend === BUILT) {
      if (!(await this.#present(file))) {
        throw new FileStorageError('file_missing', 'The file it is built from is gone', {
          sha256: file.sha256,
        });
      }
      return { kind: 'stream' };
    }
    const backend = this.#backend(file.backend);
    const delivery = backend.delivery(file.sha256);
    if (delivery.kind !== 'accel') return delivery;
    // A repack packs the bytes only after the proxy had time to open what it was handed.
    return this.#gate.run(file.sha256, async () => {
      if (!(await backend.has(file.sha256))) {
        throw new FileStorageError('file_missing', 'The file is no longer on the disk', {
          sha256: file.sha256,
        });
      }
      if (this.#compressible(file)) {
        for await (const head of await backend.open(file.sha256, { start: 0, end: 3 })) {
          if (isZstdFrame(head as Buffer)) return { kind: 'stream' };
        }
      }
      this.#handOut(file.sha256);
      return delivery;
    });
  }

  /** Notes that the proxy was handed the file now; forgets the files it opened long ago. */
  #handOut(sha256: string): void {
    const now = this.#clock.now().getTime();
    if (this.#handedOut.size >= 1000) {
      for (const [key, at] of this.#handedOut) {
        if (now - at >= ACCEL_OPEN_MS) this.#handedOut.delete(key);
      }
    }
    this.#handedOut.set(sha256, now);
  }

  /** Waits until the proxy had time to open the plain file of `sha256` it was handed last. */
  async #proxyOpened(sha256: string, signal: AbortSignal | undefined): Promise<void> {
    const handed = this.#handedOut.get(sha256);
    if (handed === undefined) return;
    const left = handed + ACCEL_OPEN_MS - this.#clock.now().getTime();
    if (left > 0) await this.#sleep(left, signal);
    this.#handedOut.delete(sha256);
  }

  /** How many stored files differ from `target`, their plain size, and what unpacking adds. */
  async pendingRepack(
    target: RepackTarget,
  ): Promise<{ files: number; bytes: number; neededBytes: number }> {
    const row = await this.#outOfLine(target)
      .select([
        sql<string>`count(*)`.as('files'),
        sql<string>`coalesce(sum(size_bytes), 0)`.as('bytes'),
        sql<string>`coalesce(sum(size_bytes - stored_bytes), 0)`.as('grown'),
      ])
      .executeTakeFirstOrThrow();
    return {
      files: Number(row.files),
      bytes: Number(row.bytes),
      neededBytes: target.level === null ? Number(row.grown) : 0,
    };
  }

  /** The stored files that differ from `target`. */
  async repackList(target: RepackTarget): Promise<Array<{ sha256: string; sizeBytes: number }>> {
    const rows = await this.#outOfLine(target)
      .select(['sha256', 'size_bytes'])
      .orderBy('sha256')
      .execute();
    return rows.map((row) => ({ sha256: row.sha256, sizeBytes: Number(row.size_bytes) }));
  }

  #outOfLine(target: RepackTarget) {
    return this.#db
      .selectFrom('stored_files')
      .where('media_type', 'in', [...target.mediaTypes])
      .where('backend', '<>', BUILT)
      .where(sql<boolean>`zstd_level is distinct from ${target.level}`);
  }

  /**
   * Brings one file to the form of `target`, in the backend that holds it. The new bytes are checked
   * against the file's hash before they replace the old ones, so a failure leaves the file as it
   * was. Answers `gone` when the file went in the meantime. Throws `file_damaged` when the file does
   * not match its hash, `file_missing` when its bytes are gone and `storage_full` when unpacking
   * would cross the reserve. An abort of `signal` stops the work and leaves the file as it was.
   */
  repack(sha256: string, target: RepackTarget, signal?: AbortSignal): Promise<'done' | 'gone'> {
    return this.#lock.run(sha256, () => this.#repackOne(sha256, target.level, signal));
  }

  async #repackOne(
    sha256: string,
    level: number | null,
    signal: AbortSignal | undefined,
  ): Promise<'done' | 'gone'> {
    const file = await this.stat(sha256);
    if (file === null) return 'gone';
    if (file.zstdLevel === level || file.backend === BUILT) return 'done';
    const backend = this.#backend(file.backend);
    // Only unpacking takes much more room; compressing must work on a disk short of space.
    if (level === null) await this.#checkSpace(backend, file.sizeBytes - file.storedBytes);
    const counter = new ByteCounter();
    const plain = await this.open(file);
    if (signal !== undefined) addAbortSignal(signal, plain);
    const staged = await backend.stage(
      level === null ? chained(plain, counter) : chained(plain, packStream(level), counter),
    );
    try {
      await this.#verify(staged, sha256);
      signal?.throwIfAborted();
      await this.#gate.run(sha256, async () => {
        if (level !== null) await this.#proxyOpened(sha256, signal);
        signal?.throwIfAborted();
        await this.#db.transaction().execute(async (trx) => {
          await trx
            .updateTable('stored_files')
            .set({ stored_bytes: counter.bytes, zstd_level: level })
            .where('sha256', '=', sha256)
            .execute();
          await staged.commit(sha256, trx);
        });
      });
    } finally {
      await staged.discard();
    }
    return 'done';
  }

  /** Throws `file_damaged` unless the staged bytes give the file of `sha256`. */
  async #verify(staged: StagedFile, sha256: string): Promise<void> {
    const hash = createHash('sha256');
    for await (const chunk of await plainStream(staged.read(), sha256))
      hash.update(chunk as Buffer);
    if (hash.digest('hex') !== sha256) {
      throw new FileStorageError('file_damaged', 'The stored file is damaged', { sha256 });
    }
  }

  /** Registers a use in the consumer's transaction. Registering the same use again does nothing. */
  async attach(trx: Kysely<Database>, use: FileUse): Promise<void> {
    await trx
      .insertInto('file_usage')
      .values({ sha256: use.sha256, consumer: use.consumer, ref_id: use.refId, role: use.role })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  /**
   * Removes the uses that match, in the consumer's transaction, and returns the files they held.
   * Pass those to `purge` once the transaction has committed.
   */
  async detach(trx: Kysely<Database>, filter: UseFilter): Promise<string[]> {
    const refIds = typeof filter.refId === 'string' ? [filter.refId] : [...filter.refId];
    if (refIds.length === 0) return [];
    let query = trx
      .deleteFrom('file_usage')
      .where('consumer', '=', filter.consumer)
      .where('ref_id', 'in', refIds);
    if (filter.role !== undefined) query = query.where('role', '=', filter.role);
    const rows = await query.returning('sha256').execute();
    return [...new Set(rows.map((row) => row.sha256))];
  }

  /**
   * Deletes each file that has no use and was not stored within the grace; returns how many went.
   * The row goes first and the bytes after it, so a crash in between leaves harmless bytes. A file
   * that a consumer column still points at without a registered use stays.
   */
  async purge(hashes: readonly string[]): Promise<number> {
    let deleted = 0;
    const queue = [...new Set(hashes)];
    for (const sha256 of queue) {
      const purged = await this.#lock.run(sha256, () => this.#purgeOne(sha256));
      if (purged === false) continue;
      deleted += 1;
      // A built file kept its source, which may have been tried already; it may go now.
      if (purged.source !== null) queue.push(purged.source);
    }
    return deleted;
  }

  /** Deletes one unused file; answers false when it stays, else the file it was built from. */
  async #purgeOne(sha256: string): Promise<false | { source: string | null }> {
    const built = await this.#db
      .selectFrom('built_files')
      .select('source_sha256')
      .where('sha256', '=', sha256)
      .executeTakeFirst();
    let row: { backend: BackendName | typeof BUILT } | undefined;
    try {
      row = await this.#db
        .deleteFrom('stored_files')
        .where('sha256', '=', sha256)
        .where('touched_at', '<', this.#graceStart())
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('file_usage')
                .select(sql`1`.as('used'))
                .whereRef('file_usage.sha256', '=', 'stored_files.sha256'),
            ),
          ),
        )
        .returning('backend')
        .executeTakeFirst();
    } catch (error) {
      if (isStillReferenced(error)) return false;
      throw error;
    }
    if (row === undefined) return false;
    const source = built?.source_sha256 ?? null;
    if (row.backend === BUILT) return { source };
    try {
      await this.#backend(row.backend).delete(sha256);
    } catch (error) {
      if (this.#onPurgeError === null) throw error;
      this.#onPurgeError(error, sha256);
    }
    return { source };
  }

  #graceStart(): Date {
    return new Date(this.#clock.now().getTime() - FILE_GRACE_MS);
  }

  /**
   * Purges every file with no use that is older than the grace: what `purge` missed because the
   * process stopped, and files stored but never used. It reads the database only, never the disk.
   */
  async cleanup(): Promise<number> {
    const rows = await this.#db
      .selectFrom('stored_files')
      .select('sha256')
      .where('touched_at', '<', this.#graceStart())
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('file_usage')
              .select(sql`1`.as('used'))
              .whereRef('file_usage.sha256', '=', 'stored_files.sha256'),
          ),
        ),
      )
      .execute();
    return this.purge(rows.map((row) => row.sha256));
  }

  /**
   * Runs `cleanup` every `everyMs` (an hour by default) until the returned function is called.
   * `before` runs first each time, for an owner whose files go on the same beat, such as one-off
   * files kept for a number of days; when it fails, `onError` hears it and the cleanup still runs.
   */
  startCleanup(
    onError: (error: unknown) => void,
    options: { everyMs?: number; before?: () => Promise<unknown> } = {},
  ): () => void {
    const { everyMs = FILE_GRACE_MS, before } = options;
    const timer = setInterval(() => {
      (async () => {
        await before?.().catch(onError);
        await this.cleanup();
      })().catch(onError);
    }, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  async stats(): Promise<FileStats> {
    const disk = this.#backends.get('disk');
    const backends = await this.#db
      .selectFrom('stored_files')
      .select([
        'backend',
        sql<string>`count(*)`.as('files'),
        sql<string>`sum(stored_bytes)`.as('bytes'),
      ])
      // Built files keep no bytes anywhere.
      .where('backend', '<>', BUILT)
      .groupBy('backend')
      .orderBy('backend')
      .execute();
    const consumers = await sql<{ consumer: string; files: string; bytes: string }>`
      select u.consumer, count(*) as files, sum(f.stored_bytes) as bytes
      from (select distinct consumer, sha256 from file_usage) u
      join stored_files f on f.sha256 = u.sha256
      group by u.consumer order by u.consumer`.execute(this.#db);
    const unused = await sql<{ n: string }>`
      select count(*) as n from stored_files f
      where not exists (select 1 from file_usage u where u.sha256 = f.sha256)`.execute(this.#db);
    return {
      disk: disk === undefined ? null : await disk.space(),
      backends: backends.map((row) => ({
        backend: row.backend as BackendName,
        files: Number(row.files),
        bytes: Number(row.bytes),
      })),
      consumers: consumers.rows.map((row) => ({
        consumer: row.consumer,
        files: Number(row.files),
        bytes: Number(row.bytes),
      })),
      unused: Number(unused.rows[0]?.n ?? 0),
    };
  }
}

/** Takes bytes and drops them, feeding `hash` when one is given. */
function sink(hash?: ReturnType<typeof createHash>): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      hash?.update(chunk);
      callback();
    },
  });
}

/**
 * Passes built bytes through and fails with `file_damaged` at the end when they do not match the
 * hash the file was stored with: its source or its recipe changed. The reader has the bytes by then,
 * but a printer upload or a download still ends in an error instead of passing as whole.
 */
class HashCheck extends Transform {
  readonly #sha256: string;
  readonly #hash = createHash('sha256');

  constructor(sha256: string) {
    super();
    this.#sha256 = sha256;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.#hash.update(chunk);
    callback(null, chunk);
  }

  override _flush(callback: TransformCallback): void {
    if (this.#hash.digest('hex') === this.#sha256) callback();
    else {
      callback(
        new FileStorageError('file_damaged', 'The built file does not match its hash', {
          sha256: this.#sha256,
        }),
      );
    }
  }
}
