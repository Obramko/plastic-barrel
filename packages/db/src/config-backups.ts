import type { ConfigBackupStore, ConfigFileVersion } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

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
 * Backed-up configuration files of every printer (spec 4.15): content once per printer and hash,
 * versions per file. Everything goes when its printer is deleted.
 */
export class ConfigBackupRepository implements Omit<ConfigBackupStore, 'logChange'> {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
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

  async save(
    printerId: string,
    takenAt: Date,
    versions: ConfigFileVersion[],
    keep: number,
  ): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const blobs = new Map<string, string>();
      for (const version of versions) {
        if (version.sha256 !== null && version.content !== null) {
          blobs.set(version.sha256, version.content);
        }
      }
      if (blobs.size > 0) {
        await trx
          .insertInto('config_blobs')
          .values(
            [...blobs].map(([sha256, content]) => ({ printer_id: printerId, sha256, content })),
          )
          .onConflict((oc) => oc.columns(['printer_id', 'sha256']).doNothing())
          .execute();
      }
      if (versions.length > 0) {
        await trx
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
          .execute();
      }
      await sql`
        delete from config_versions where id in (
          select id from (
            select id, row_number() over (
              partition by path order by taken_at desc, id desc
            ) as place
            from config_versions where printer_id = ${printerId}
          ) ranked where place > ${keep}
        )`.execute(trx);
      await sql`
        delete from config_blobs b where b.printer_id = ${printerId} and not exists (
          select 1 from config_versions v where v.printer_id = b.printer_id and v.sha256 = b.sha256
        )`.execute(trx);
    });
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
      .selectFrom('config_versions as v')
      .leftJoin('config_blobs as b', (join) =>
        join.onRef('b.printer_id', '=', 'v.printer_id').onRef('b.sha256', '=', 'v.sha256'),
      )
      .select([
        'v.id',
        'v.path',
        'v.sha256',
        'v.size_bytes',
        'v.modified_at',
        'v.taken_at',
        'b.content',
      ])
      .where('v.printer_id', '=', printerId)
      .where('v.id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : { ...toRecord(row), content: row.content };
  }
}
