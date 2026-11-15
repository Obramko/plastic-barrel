import type { ObjectSettings, SettingDifference } from '@plastic-barrel/core';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';
import type { FileStore } from './files/store.ts';
import type { PlateFileRepository } from './plate-files.ts';

/** What the farm read from a project when it was attached (plate version project design). */
export interface ProjectInfo {
  /** The plate of the project the version was sliced from; null when none matched or unchecked. */
  plateIndex: number | null;
  /** The slicer that saved it; `checked` false for a layout the farm does not read yet. */
  slicer: { name: string | null; version: string | null; checked: boolean };
  objectSettings: ObjectSettings[];
  differences: SettingDifference[];
}

export interface StoredProject extends ProjectInfo {
  sha256: string;
  attachedBy: string | null;
  attachedAt: Date;
}

/**
 * The slicer projects of plate versions (plate version project design, "Storage and data"). The
 * file is the version's file with role `project`, used with consumer `plate_version`; the row keeps
 * what was read from it. A version has at most one project; versions may share the bytes.
 */
export class PlateVersionProjectRepository {
  readonly #db: Kysely<Database>;
  readonly #plateFiles: PlateFileRepository;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, plateFiles: PlateFileRepository, files: FileStore) {
    this.#db = db;
    this.#plateFiles = plateFiles;
    this.#files = files;
  }

  /**
   * Gives a version its project, in `trx` when given, replacing one it had. Without `trx` the
   * replaced bytes go once nothing else uses them; with it, the caller purges what this returns.
   */
  async attach(
    versionId: string,
    sha256: string,
    info: ProjectInfo,
    by: string | null,
    at: Date,
    trx?: Transaction<Database>,
  ): Promise<string[]> {
    const work = async (tx: Transaction<Database>) => {
      const released = await this.#plateFiles.release(tx, versionId, 'project');
      await this.#plateFiles.attach(tx, versionId, 'project', sha256);
      const row = {
        plate_index: info.plateIndex,
        slicer: JSON.stringify(info.slicer),
        object_settings: JSON.stringify(info.objectSettings),
        differences: JSON.stringify(info.differences),
        attached_by: by,
        attached_at: at,
      };
      await tx
        .insertInto('plate_version_projects')
        .values({ version_id: versionId, ...row })
        .onConflict((oc) => oc.column('version_id').doUpdateSet(row))
        .execute();
      return released.filter((hash) => hash !== sha256);
    };
    if (trx !== undefined) return work(trx);
    const released = await this.#db.transaction().execute(work);
    await this.#files.purge(released);
    return [];
  }

  /** The version's project; null when it has none. */
  async get(versionId: string): Promise<StoredProject | null> {
    const row = await this.#db
      .selectFrom('plate_version_projects as p')
      .innerJoin('plate_version_files as f', (join) =>
        join.onRef('f.version_id', '=', 'p.version_id').on('f.role', '=', 'project'),
      )
      .select([
        'f.sha256',
        'p.plate_index',
        'p.slicer',
        'p.object_settings',
        'p.differences',
        'p.attached_by',
        'p.attached_at',
      ])
      .where('p.version_id', '=', versionId)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      sha256: row.sha256,
      plateIndex: row.plate_index,
      slicer: row.slicer as ProjectInfo['slicer'],
      objectSettings: row.object_settings as ObjectSettings[],
      differences: row.differences as SettingDifference[],
      attachedBy: row.attached_by,
      attachedAt: row.attached_at,
    };
  }

  /** Removes the version's project; the version and its gcode stay. False when it had none. */
  async remove(versionId: string): Promise<boolean> {
    const { found, released } = await this.#db.transaction().execute(async (trx) => {
      const deleted = await trx
        .deleteFrom('plate_version_projects')
        .where('version_id', '=', versionId)
        .executeTakeFirst();
      const released = await this.#plateFiles.release(trx, versionId, 'project');
      return { found: Number(deleted.numDeletedRows) > 0 || released.length > 0, released };
    });
    await this.#files.purge(released);
    return found;
  }
}
