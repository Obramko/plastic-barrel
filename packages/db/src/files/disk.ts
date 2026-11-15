import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Kysely } from 'kysely';
import type { Database } from '../database.ts';
import type { ByteRange, Delivery, StagedFile, StorageBackend } from './backend.ts';
import { FileStorageError } from './errors.ts';

export interface DiskBackendOptions {
  /** The folder that holds `blobs/` and `tmp/`. */
  dir: string;
  /** Switches delivery to `accel`: the internal location of the `blobs/` folder, such as `/_files/`. */
  accelPrefix?: string | null;
  /** Replaceable in tests. */
  statfs?: (path: string) => Promise<{ bavail: number; blocks: number; bsize: number }>;
  /** Where a staged file is written; replaceable in tests. */
  tempStream?: (path: string) => Writable;
  /** Flushes a folder's entries to the disk; replaceable in tests. */
  syncDir?: (path: string) => Promise<void>;
}

/** The file in the volume's root that names the farm whose files the volume holds. */
export const VOLUME_MARKER = '.plastic-barrel-volume';
/** The `system_state` key of the volume id that the marker must name. */
const VOLUME_KEY = 'files_volume';

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
}

/** Makes the entries of a folder (a created file, a rename) survive a power cut. */
async function syncDir(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Keeps files as `blobs/ab/cd/<sha256>` under one folder. Bytes are written to `tmp/` first and
 * renamed into place, which is atomic because both folders are on the same volume.
 */
export class DiskBackend implements StorageBackend {
  readonly name = 'disk';
  readonly #dir: string;
  readonly #accelPrefix: string | null;
  readonly #statfs: NonNullable<DiskBackendOptions['statfs']>;
  readonly #tempStream: NonNullable<DiskBackendOptions['tempStream']>;
  readonly #syncDir: NonNullable<DiskBackendOptions['syncDir']>;

  constructor(options: DiskBackendOptions) {
    this.#dir = options.dir;
    this.#accelPrefix = options.accelPrefix ?? null;
    this.#statfs = options.statfs ?? ((path) => statfs(path));
    this.#tempStream = options.tempStream ?? ((path) => createWriteStream(path, { flags: 'wx' }));
    this.#syncDir = options.syncDir ?? syncDir;
  }

  /**
   * Creates `blobs/` and `tmp/` and empties `tmp/`. Whatever is in `tmp/` at start is left over from
   * a crashed write; this is safe only because `tmp/` belongs to this one process.
   */
  async prepare(): Promise<void> {
    await mkdir(join(this.#dir, 'blobs'), { recursive: true });
    await mkdir(this.#tempDir(), { recursive: true });
    for (const name of await readdir(this.#tempDir())) {
      await rm(join(this.#tempDir(), name), { recursive: true, force: true });
    }
  }

  /**
   * Checks that the folder is this farm's volume: its marker names the volume id the database keeps.
   * A folder without a marker is claimed only while the farm has no file on the disk, so a volume
   * that is not mounted stops the start instead of turning into missing files (spec section 9).
   */
  async claim(db: Kysely<Database>): Promise<void> {
    await db
      .insertInto('system_state')
      .values({ key: VOLUME_KEY, value: JSON.stringify(randomUUID()) })
      .onConflict((oc) => oc.column('key').doNothing())
      .execute();
    const row = await db
      .selectFrom('system_state')
      .select('value')
      .where('key', '=', VOLUME_KEY)
      .executeTakeFirstOrThrow();
    const id = String(row.value);
    const markerPath = join(this.#dir, VOLUME_MARKER);
    let marker: string | null = null;
    try {
      marker = (await readFile(markerPath, 'utf8')).trim();
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error;
    }
    if (marker === id) return;
    if (marker !== null) {
      throw new Error(
        `PB_FILES_DIR (${this.#dir}) holds the files of another farm: its marker names volume ${marker}, this database expects ${id}. Point PB_FILES_DIR at this farm's volume.`,
      );
    }
    const { n } = await db
      .selectFrom('stored_files')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('backend', '=', 'disk')
      .executeTakeFirstOrThrow();
    const onDisk = Number(n);
    if (onDisk > 0) {
      throw new Error(
        `PB_FILES_DIR (${this.#dir}) has no volume marker, but the database lists ${onDisk} ${onDisk === 1 ? 'file' : 'files'} on the disk. The volume is probably not mounted: mount the folder that holds this farm's files. docs/user/en/running-the-server/file-storage.md says what to do if they are lost.`,
      );
    }
    await mkdir(this.#dir, { recursive: true });
    const handle = await open(markerPath, 'wx');
    try {
      await handle.writeFile(`${id}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await this.#syncDir(this.#dir);
  }

  /** The place of the bytes of `sha256` on disk. */
  blobPath(sha256: string): string {
    return join(this.#dir, 'blobs', sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  }

  async stage(source: Readable): Promise<StagedFile> {
    const tempPath = join(this.#tempDir(), randomBytes(16).toString('hex'));
    try {
      await pipeline(source, this.#tempStream(tempPath));
    } catch (error) {
      await rm(tempPath, { force: true });
      if (isErrno(error, 'ENOSPC')) {
        throw new FileStorageError('storage_full', 'The disk is full', { cause: 'ENOSPC' });
      }
      throw error;
    }
    return {
      commit: async (sha256: string, _trx: Kysely<Database>) => {
        try {
          await this.#place(tempPath, sha256);
        } catch (error) {
          // A delayed allocation can report a full disk only at the flush.
          if (isErrno(error, 'ENOSPC')) {
            throw new FileStorageError('storage_full', 'The disk is full', { cause: 'ENOSPC' });
          }
          throw error;
        }
      },
      read: () => createReadStream(tempPath),
      discard: () => rm(tempPath, { force: true }),
    };
  }

  /** Flushes the staged bytes and renames them into `blobs/`, durably. */
  async #place(tempPath: string, sha256: string): Promise<void> {
    const handle = await open(tempPath, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    const target = this.blobPath(sha256);
    const folder = dirname(target);
    await mkdir(folder, { recursive: true });
    // Renaming over an existing blob replaces it with the same bytes.
    await rename(tempPath, target);
    // The row that names the file commits right after; the rename and any new folders must survive
    // a power cut by then, even on a volume apart from PostgreSQL's.
    for (const path of [folder, dirname(folder), join(this.#dir, 'blobs')]) {
      await this.#syncDir(path);
    }
  }

  async has(sha256: string): Promise<boolean> {
    try {
      return (await stat(this.blobPath(sha256))).isFile();
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return false;
      throw error;
    }
  }

  async open(sha256: string, range?: ByteRange): Promise<Readable> {
    const path = this.blobPath(sha256);
    try {
      await stat(path);
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        throw new FileStorageError('file_missing', 'The file is no longer on the disk', { sha256 });
      }
      throw error;
    }
    return range === undefined
      ? createReadStream(path)
      : createReadStream(path, { start: range.start, end: range.end });
  }

  delivery(sha256: string): Delivery {
    if (this.#accelPrefix === null) return { kind: 'stream' };
    return {
      kind: 'accel',
      path: `${this.#accelPrefix}${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`,
    };
  }

  async delete(sha256: string): Promise<void> {
    await rm(this.blobPath(sha256), { force: true });
  }

  async space(): Promise<{ totalBytes: number; freeBytes: number }> {
    const { bavail, blocks, bsize } = await this.#statfs(this.#dir);
    return { totalBytes: blocks * bsize, freeBytes: bavail * bsize };
  }

  #tempDir(): string {
    return this.tempDir;
  }

  /** The folder of bytes on their way in, emptied at every start; it belongs to this one process. */
  get tempDir(): string {
    return join(this.#dir, 'tmp');
  }
}
