import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';
import type { FileStore } from './files/store.ts';

/** The files a plate version keeps (M2b spec 2.5). */
export type VersionFileRole = 'original' | 'marked' | 'thumbnail' | 'project';
export const VERSION_FILE_ROLES: readonly VersionFileRole[] = [
  'original',
  'marked',
  'thumbnail',
  'project',
];

/** An object of a version's file and the part it prints; `partId` null is "not a part". */
export interface VersionObject {
  name: string;
  outline: Array<[number, number]> | null;
  partId: string | null;
}

/**
 * The files and objects of plate versions (M2b spec 2.5, 12). Each file is a row here and a use of
 * the stored file with consumer `plate_version` and the file's role, written in the caller's
 * transaction.
 */
export class PlateFileRepository {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#files = files;
  }

  /** Gives a version a file in one role; the same role again replaces the row, not the old use. */
  async attach(
    trx: Transaction<Database>,
    versionId: string,
    role: VersionFileRole,
    sha256: string,
  ): Promise<void> {
    await trx
      .insertInto('plate_version_files')
      .values({ version_id: versionId, role, sha256 })
      .onConflict((oc) => oc.columns(['version_id', 'role']).doUpdateSet({ sha256 }))
      .execute();
    await this.#files.attach(trx, { sha256, consumer: 'plate_version', refId: versionId, role });
  }

  /**
   * Takes a version's files away, all or one role, and returns the stored files they held; pass
   * them to `FileStore.purge` once the transaction has committed.
   */
  async release(
    trx: Transaction<Database>,
    versionId: string,
    role?: VersionFileRole,
  ): Promise<string[]> {
    let query = trx.deleteFrom('plate_version_files').where('version_id', '=', versionId);
    if (role !== undefined) query = query.where('role', '=', role);
    await query.execute();
    return this.#files.detach(trx, {
      consumer: 'plate_version',
      refId: versionId,
      ...(role === undefined ? {} : { role }),
    });
  }

  /**
   * Deletes a version's files, its project among them, and marks it (M2b spec 2.5); the version
   * stays. The storage layer drops the bytes once nothing else uses them.
   */
  async deleteFiles(versionId: string, at: Date): Promise<void> {
    const released = await this.#db.transaction().execute(async (trx) => {
      const held = await this.release(trx, versionId);
      await trx.deleteFrom('plate_version_projects').where('version_id', '=', versionId).execute();
      await trx
        .updateTable('plate_versions')
        .set({ files_deleted_at: at })
        .where('id', '=', versionId)
        .execute();
      return held;
    });
    await this.#files.purge(released);
  }

  /** The hash of each of a version's files, null for a role it does not have. */
  async files(versionId: string): Promise<Record<VersionFileRole, string | null>> {
    const rows = await this.#db
      .selectFrom('plate_version_files')
      .select(['role', 'sha256'])
      .where('version_id', '=', versionId)
      .execute();
    const byRole = new Map(rows.map((row) => [row.role, row.sha256]));
    return {
      original: byRole.get('original') ?? null,
      marked: byRole.get('marked') ?? null,
      thumbnail: byRole.get('thumbnail') ?? null,
      project: byRole.get('project') ?? null,
    };
  }

  /** Stores a version's objects in file order, replacing any it had. */
  async setObjects(
    trx: Transaction<Database>,
    versionId: string,
    objects: VersionObject[],
  ): Promise<void> {
    await trx.deleteFrom('plate_version_objects').where('version_id', '=', versionId).execute();
    if (objects.length === 0) return;
    await trx
      .insertInto('plate_version_objects')
      .values(
        objects.map((object, position) => ({
          version_id: versionId,
          position,
          name: object.name,
          outline: object.outline === null ? null : JSON.stringify(object.outline),
          part_id: object.partId,
        })),
      )
      .execute();
  }

  async objects(versionId: string): Promise<VersionObject[]> {
    const rows = await this.#db
      .selectFrom('plate_version_objects')
      .select(['name', 'outline', 'part_id'])
      .where('version_id', '=', versionId)
      .orderBy('position')
      .execute();
    return rows.map((row) => ({
      name: row.name,
      outline: row.outline as VersionObject['outline'],
      partId: row.part_id,
    }));
  }

  /** The version whose original is these bytes, newest first; null when no version has them. */
  async versionOfOriginal(sha256: string): Promise<{
    versionId: string;
    plateId: string;
    plateName: string;
    versionNumber: number;
  } | null> {
    const row = await this.#db
      .selectFrom('plate_version_files')
      .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_files.version_id')
      .innerJoin('plates', 'plates.id', 'plate_versions.plate_id')
      .select([
        'plate_versions.id as versionId',
        'plates.id as plateId',
        'plates.name as plateName',
        'plate_versions.number',
      ])
      .where('plate_version_files.role', '=', 'original')
      .where('plate_version_files.sha256', '=', sha256)
      .orderBy('plate_versions.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined
      ? null
      : {
          versionId: row.versionId,
          plateId: row.plateId,
          plateName: row.plateName,
          versionNumber: row.number,
        };
  }

  /** The original of the plate's highest version that has one; null when none has. */
  async newestOriginal(plateId: string): Promise<{ versionNumber: number; sha256: string } | null> {
    const row = await this.#db
      .selectFrom('plate_version_files')
      .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_files.version_id')
      .select(['plate_versions.number', 'plate_version_files.sha256'])
      .where('plate_versions.plate_id', '=', plateId)
      .where('plate_version_files.role', '=', 'original')
      .orderBy('plate_versions.number', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? null : { versionNumber: row.number, sha256: row.sha256 };
  }
}
