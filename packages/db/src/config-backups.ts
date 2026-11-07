import { Readable } from 'node:stream';
import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigBackupStore,
  type ConfigFileVersion,
} from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';
import type { FileKind, FileStore } from './files/index.ts';

const TEXT_TYPE = 'text/plain; charset=utf-8';
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * A backup reads at most `CONFIG_FILE_MAX_BYTES` from the printer and decodes them as UTF-8; each
 * invalid byte becomes U+FFFD, three bytes long. The stored text can therefore be three times as long.
 */
const CONFIG_STORED_MAX_BYTES = 3 * CONFIG_FILE_MAX_BYTES;

/**
 * The kind of file the configuration backups store (file storage design, section 10): UTF-8 text
 * up to the size a backup copies, with no NUL byte. The database backend keeps it by default.
 */
export const CONFIG_KIND: FileKind = {
  name: 'config',
  maxBytes: CONFIG_STORED_MAX_BYTES,
  // The whole file, so a character is never cut in two before the UTF-8 check.
  headBytes: CONFIG_STORED_MAX_BYTES,
  detect(head) {
    if (head.includes(0)) return null;
    try {
      UTF8.decode(head);
    } catch {
      return null;
    }
    return TEXT_TYPE;
  },
  defaultBackend: 'database',
};

/** The consumer name and role under which a version holds its content. */
const CONSUMER = 'config_version';
const ROLE = 'content';

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** One stored version of a configuration file, without its content. */
export interface ConfigVersionRecord {
  id: number;
  path: string;
  takenAt: Date;
  /** The file was gone when the backup ran. */
  removed: boolean;
  sizeBytes: number | null;
  modifiedAt: Date | null;
}

export interface ConfigVersionContent extends ConfigVersionRecord {
  /** Null for a removed file. */
  content: string | null;
}

export interface ConfigFileHistory {
  path: string;
  /** Newest first. */
  versions: ConfigVersionRecord[];
}

type VersionRow = {
  id: number;
  path: string;
  sha256: string | null;
  size_bytes: number | null;
  modified_at: Date | null;
  taken_at: Date;
};

function toRecord(row: VersionRow): ConfigVersionRecord {
  return {
    id: row.id,
    path: row.path,
    takenAt: row.taken_at,
    removed: row.sha256 === null,
    sizeBytes: row.size_bytes,
    modifiedAt: row.modified_at,
  };
}

/**
 * Backed-up configuration files of every printer (spec 4.15): versions per file, their content in
 * the file store once per hash for the whole farm. A version's content goes when the last version
 * that holds it is pruned or its printer is deleted.
 */
export class ConfigBackupRepository implements Omit<ConfigBackupStore, 'logChange' | 'logUnread'> {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#files = files;
  }

  async latest(printerId: string): Promise<Map<string, string | null>> {
    const rows = await this.#db
      .selectFrom('config_versions')
      .select(['path', 'sha256'])
      .distinctOn('path')
      .where('printer_id', '=', printerId)
      .orderBy('path')
      .orderBy('taken_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    return new Map(rows.map((row) => [row.path, row.sha256]));
  }

  /**
   * Stores the versions and prunes each file to its newest `keep`. The contents go into the file
   * store first; if the store refuses one (a full disk, say) this rejects and nothing is written.
   */
  async save(
    printerId: string,
    takenAt: Date,
    versions: ConfigFileVersion[],
    keep: number,
  ): Promise<void> {
    const contents = new Map<string, string>();
    for (const version of versions) {
      if (version.sha256 !== null && version.content !== null) {
        contents.set(version.sha256, version.content);
      }
    }
    for (const [sha256, content] of contents) {
      const stored = await this.#files.put(Readable.from([Buffer.from(content)]), CONFIG_KIND);
      if (stored.sha256 !== sha256) {
        throw new Error(`Configuration content hashes to ${stored.sha256}, not ${sha256}`);
      }
    }
    const released = await this.#db.transaction().execute(async (trx) => {
      if (versions.length > 0) {
        const rows = await trx
          .insertInto('config_versions')
          .values(
            versions.map((version) => ({
              printer_id: printerId,
              path: version.path,
              sha256: version.sha256,
              size_bytes: version.sizeBytes,
              modified_at: version.modifiedAt,
              taken_at: takenAt,
            })),
          )
          .returning(['id', 'sha256'])
          .execute();
        for (const row of rows) {
          if (row.sha256 === null) continue;
          await this.#files.attach(trx, {
            sha256: row.sha256,
            consumer: CONSUMER,
            refId: String(row.id),
            role: ROLE,
          });
        }
      }
      const pruned = await sql<{ id: number }>`
        delete from config_versions where id in (
          select id from (
            select id, row_number() over (
              partition by path order by taken_at desc, id desc
            ) as place
            from config_versions where printer_id = ${printerId}
          ) ranked where place > ${keep}
        ) returning id`.execute(trx);
      return this.#files.detach(trx, {
        consumer: CONSUMER,
        refId: pruned.rows.map((row) => String(row.id)),
        role: ROLE,
      });
    });
    await this.#files.purge(released);
  }

  /** Every file the printer has versions of, by path, each with its versions newest first. */
  async files(printerId: string): Promise<ConfigFileHistory[]> {
    const rows = await this.#db
      .selectFrom('config_versions')
      .select(['id', 'path', 'sha256', 'size_bytes', 'modified_at', 'taken_at'])
      .where('printer_id', '=', printerId)
      .orderBy('path')
      .orderBy('taken_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    const files: ConfigFileHistory[] = [];
    for (const row of rows) {
      const last = files.at(-1);
      if (last?.path === row.path) last.versions.push(toRecord(row));
      else files.push({ path: row.path, versions: [toRecord(row)] });
    }
    return files;
  }

  /** One version with its content, or null when the printer has no such version. */
  async version(printerId: string, id: number): Promise<ConfigVersionContent | null> {
    const row = await this.#db
      .selectFrom('config_versions')
      .select(['id', 'path', 'sha256', 'size_bytes', 'modified_at', 'taken_at'])
      .where('printer_id', '=', printerId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    if (row.sha256 === null) return { ...toRecord(row), content: null };
    const file = await this.#files.stat(row.sha256);
    if (file === null) {
      throw new Error(`Configuration version ${id} points at a file the store does not know`);
    }
    const bytes = await readAll(await this.#files.open(file));
    return { ...toRecord(row), content: bytes.toString('utf8') };
  }
}
