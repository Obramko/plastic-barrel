import { Transform } from 'node:stream';
import { createMarker } from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';
import type { FileRecipe, FileStore } from './files/store.ts';

/**
 * The recipe that makes a version's marked copy from its original (12.4bm): the original with the
 * version marker (R4), the version id as its argument. A marked copy is stored as its hash alone
 * and made again whenever a printer gets it, so what this recipe gives must never change: a printer
 * checks the file against that hash. A changed marker takes a new recipe name and keeps this one.
 */
export const MARKED_COPY_RECIPE = 'version-marker-1';

/** A byte stream that puts the version marker into a gcode file once (R4), around `createMarker`. */
export function markerTransform(versionId: string): Transform {
  const marker = createMarker(versionId);
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      for (const part of marker.push(chunk)) this.push(part);
      done();
    },
    flush(done) {
      for (const part of marker.end()) this.push(part);
      done();
    },
  });
}

/** The recipes of plate version files, for the file store. */
export const PLATE_FILE_RECIPES: Readonly<Record<string, FileRecipe>> = {
  [MARKED_COPY_RECIPE]: markerTransform,
};

/** What `shareMarkedCopies` did. */
export interface SharedCopies {
  /** Marked copies now made from their original, their own bytes deleted. */
  built: number;
  /** Marked copies the recipe does not give, such as ones an older marker made; they stay. */
  kept: number;
  /** Pairs that could not be read, each told to `onError`; they stay. */
  failed: number;
}

const SHARE_PAGE = 100;
/** The `system_state` key set once every marked copy was looked at without a failure. */
const SHARED_KEY = 'marked_copies_shared';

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
        // A version the cleanup took the file of keeps that day.
        .set({ files_deleted_at: sql`coalesce(files_deleted_at, ${at})` })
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

  /**
   * Turns every marked copy that keeps its own bytes into one made from its version's original
   * (12.4bm), one version at a time: a copy whose bytes the recipe gives exactly is built, any other
   * stays as it is. Runs at start once the server is up. A run without a failure is the last: the
   * kept copies are not read again, and new copies are built from the start.
   */
  async shareMarkedCopies(
    onError: (error: unknown, versionId: string) => void = () => {},
  ): Promise<SharedCopies> {
    const result: SharedCopies = { built: 0, kept: 0, failed: 0 };
    const done = await this.#db
      .selectFrom('system_state')
      .select('key')
      .where('key', '=', SHARED_KEY)
      .executeTakeFirst();
    if (done !== undefined) return result;
    let after: string | null = null;
    for (;;) {
      let query = this.#db
        .selectFrom('plate_version_files as marked')
        .innerJoin('plate_version_files as original', (join) =>
          join
            .onRef('original.version_id', '=', 'marked.version_id')
            .on('original.role', '=', 'original'),
        )
        .innerJoin('stored_files', 'stored_files.sha256', 'marked.sha256')
        .select([
          'marked.version_id as versionId',
          'marked.sha256 as marked',
          'original.sha256 as original',
        ])
        .where('marked.role', '=', 'marked')
        .where('stored_files.backend', '<>', 'built');
      if (after !== null) query = query.where('marked.version_id', '>', after);
      const page = await query.orderBy('marked.version_id').limit(SHARE_PAGE).execute();
      if (page.length === 0) break;
      for (const pair of page) {
        try {
          const original = await this.#files.stat(pair.original);
          const outcome =
            original === null
              ? 'gone'
              : await this.#files.share(pair.marked, original, {
                  recipe: MARKED_COPY_RECIPE,
                  argument: pair.versionId,
                });
          if (outcome === 'built') result.built += 1;
          else result.kept += 1;
        } catch (error) {
          result.failed += 1;
          onError(error, pair.versionId);
        }
      }
      after = page.at(-1)?.versionId ?? null;
    }
    if (result.failed === 0) {
      await this.#db
        .insertInto('system_state')
        .values({ key: SHARED_KEY, value: JSON.stringify(true) })
        .onConflict((oc) => oc.column('key').doNothing())
        .execute();
    }
    return result;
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

  /** The object names and parts of several versions, by version id; one without objects is absent. */
  async objectsOf(
    versionIds: readonly string[],
  ): Promise<Map<string, Array<Pick<VersionObject, 'name' | 'partId'>>>> {
    const objects = new Map<string, Array<Pick<VersionObject, 'name' | 'partId'>>>();
    if (versionIds.length === 0) return objects;
    const rows = await this.#db
      .selectFrom('plate_version_objects')
      .select(['version_id', 'name', 'part_id'])
      .where('version_id', 'in', [...versionIds])
      .orderBy('version_id')
      .orderBy('position')
      .execute();
    for (const row of rows) {
      const own = objects.get(row.version_id) ?? [];
      own.push({ name: row.name, partId: row.part_id });
      objects.set(row.version_id, own);
    }
    return objects;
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
