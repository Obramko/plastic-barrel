import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';
import type { FileStore } from './files/store.ts';
import type { PlateFileRepository } from './plate-files.ts';

/** Which versions lose their files (version file cleanup spec 2). */
export interface VersionCleanupRule {
  /** The newest versions of each plate that always keep theirs. */
  keep: number;
  /** A version printed, or made, since then keeps its files. */
  before: Date;
}

/** What a cleanup would take now. */
export interface VersionCleanupPreview {
  versions: number;
  plates: number;
  /** The bytes that leave the storage; a file something else also uses frees nothing. */
  bytes: number;
}

/** The sliced files: what a version prints from. */
const SLICED = ['original', 'marked'] as const;
/** What a cleanup deletes; the picture stays with the version. */
const CLEANED = [...SLICED, 'project'] as const;

/**
 * Deletes the sliced files and slicer projects of old plate versions, and says beforehand what that
 * frees (12.4ba).
 */
export class VersionCleanupRepository {
  readonly #db: Kysely<Database>;
  readonly #files: Pick<FileStore, 'purge'>;
  readonly #versionFiles: Pick<PlateFileRepository, 'release'>;

  constructor(
    db: Kysely<Database>,
    files: Pick<FileStore, 'purge'>,
    versionFiles: Pick<PlateFileRepository, 'release'>,
  ) {
    this.#db = db;
    this.#files = files;
    this.#versionFiles = versionFiles;
  }

  async preview(rule: VersionCleanupRule): Promise<VersionCleanupPreview> {
    const old = await this.#old(this.#db, rule);
    if (old.length === 0) return { versions: 0, plates: 0, bytes: 0 };
    const ids = old.map(({ id }) => id);
    const { rows } = await sql<{ bytes: string }>`
      select coalesce(sum(f.stored_bytes), 0) as bytes from stored_files f
      where f.backend <> 'built'
        and exists (select 1 from plate_version_files v
          where v.sha256 = f.sha256 and v.version_id = any(${ids}::uuid[])
            and v.role = any(${[...CLEANED]}::text[]))
        and not exists (select 1 from file_usage u
          where u.sha256 = f.sha256
            and not (u.consumer = 'plate_version' and u.role = any(${[...CLEANED]}::text[])
              and u.ref_id = any(${ids}::text[])))`.execute(this.#db);
    return {
      versions: old.length,
      plates: new Set(old.map(({ plateId }) => plateId)).size,
      bytes: Number(rows[0]?.bytes ?? 0),
    };
  }

  /**
   * Deletes the files the rule names, plate by plate, and marks their versions; returns how many
   * versions lost theirs. Each plate is locked and checked again, so a version a person makes
   * current meanwhile keeps its files.
   */
  async clean(rule: VersionCleanupRule, at: Date): Promise<number> {
    const plates = new Set((await this.#old(this.#db, rule)).map(({ plateId }) => plateId));
    let cleaned = 0;
    for (const plateId of plates) {
      const released = await this.#db.transaction().execute(async (trx) => {
        await trx
          .selectFrom('plates')
          .select('id')
          .where('id', '=', plateId)
          .forUpdate()
          .executeTakeFirst();
        const held: string[] = [];
        for (const { id } of await this.#old(trx, rule, plateId)) {
          for (const role of CLEANED)
            held.push(...(await this.#versionFiles.release(trx, id, role)));
          await trx.deleteFrom('plate_version_projects').where('version_id', '=', id).execute();
          await trx
            .updateTable('plate_versions')
            // A version whose sliced files went earlier keeps that day.
            .set({ files_deleted_at: sql`coalesce(files_deleted_at, ${at})` })
            .where('id', '=', id)
            .execute();
          cleaned += 1;
        }
        return held;
      });
      await this.#files.purge(released);
    }
    return cleaned;
  }

  /**
   * The versions the rule names now. The current one is as `currentVersion` in core finds it. A
   * version whose sliced files are gone already is named for its project; one a person added since
   * then counts from the day it was added.
   */
  async #old(
    db: Kysely<Database>,
    { keep, before }: VersionCleanupRule,
    plateId: string | null = null,
  ): Promise<Array<{ id: string; plateId: string }>> {
    const { rows } = await sql<{ id: string; plate_id: string }>`
      with ranked as (
        select v.id, v.plate_id, v.created_at,
          row_number() over (partition by v.plate_id order by v.number desc) as place,
          exists (select 1 from plate_version_files f
            where f.version_id = v.id and f.role = any(${[...SLICED]}::text[]))
          or (v.files_deleted_at is not null
            and exists (select 1 from plate_version_files f
              where f.version_id = v.id and f.role = 'project')
            and not exists (select 1 from plate_version_projects p
              where p.version_id = v.id and p.attached_at > v.files_deleted_at
                and p.attached_at >= ${before})) as has_file,
          v.id = first_value(v.id) over (partition by v.plate_id order by
            (v.duration_s is not null and v.bed_temp_c is not null and exists (
              select 1 from plate_version_files f where f.version_id = v.id and f.role = 'marked'
            )) desc, v.number desc) as newest_printable
        from plate_versions v
        where v.deleted_at is null
          and (${plateId}::uuid is null or v.plate_id = ${plateId}::uuid)
      )
      select r.id, r.plate_id from ranked r join plates p on p.id = r.plate_id
      where r.has_file and r.place > ${keep} and not r.newest_printable
        and p.chosen_version_id is distinct from r.id
        and r.created_at < ${before}
        and not exists (select 1 from print_runs run where run.version_id = r.id
          and (run.created_at >= ${before} or run.state <> 'ended'
            or (run.outcome = 'complete' and run.settled_at is null and run.printer_id is not null)))
        and not exists (select 1 from distributions d
          join distribution_targets t on t.distribution_id = d.id
          where d.version_id = r.id and t.state in ('waiting', 'sending', 'retry'))
      order by r.plate_id, r.id`.execute(db);
    return rows.map((row) => ({ id: row.id, plateId: row.plate_id }));
  }
}
