import type { SlicerSettings } from '@plastic-barrel/core';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';

/** A version's settings row: null settings when its file carried no settings block. */
export interface StoredVersionSettings {
  settings: SlicerSettings | null;
  readAt: Date;
}

/**
 * The slicer settings of plate versions (plate version slicer settings design, "Data"). A row is
 * written once, when the version's file is read, and outlives the version's files.
 */
export class PlateVersionSettingsRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Writes a version's settings, in `trx` when given; a version that has a row keeps it. */
  async put(
    versionId: string,
    settings: SlicerSettings | null,
    at: Date,
    trx?: Transaction<Database>,
  ): Promise<void> {
    await (trx ?? this.#db)
      .insertInto('plate_version_settings')
      .values({
        version_id: versionId,
        settings: settings === null ? null : JSON.stringify(settings),
        read_at: at,
      })
      .onConflict((oc) => oc.column('version_id').doNothing())
      .execute();
  }

  /** The version's settings row; null when its settings are not known. */
  async get(versionId: string): Promise<StoredVersionSettings | null> {
    const row = await this.#db
      .selectFrom('plate_version_settings')
      .select(['settings', 'read_at'])
      .where('version_id', '=', versionId)
      .executeTakeFirst();
    if (row === undefined) return null;
    return { settings: (row.settings as SlicerSettings | null) ?? null, readAt: row.read_at };
  }

  /** Versions that have an original file and no settings row, oldest first, with that file. */
  async missing(): Promise<Array<{ versionId: string; sha256: string }>> {
    const rows = await this.#db
      .selectFrom('plate_version_files as f')
      .innerJoin('plate_versions as v', 'v.id', 'f.version_id')
      .leftJoin('plate_version_settings as s', 's.version_id', 'f.version_id')
      .select(['f.version_id', 'f.sha256'])
      .where('f.role', '=', 'original')
      .where('s.version_id', 'is', null)
      .orderBy('v.created_at')
      .orderBy('v.id')
      .execute();
    return rows.map((row) => ({ versionId: row.version_id, sha256: row.sha256 }));
  }
}
