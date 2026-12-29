import {
  currentVersion,
  type FillBed,
  type FillObject,
  fillBedName,
  fillFileName,
  sameSet,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, FillBedsTable } from './database.ts';
import type { FileStore } from './files/store.ts';
import type { PlateRepository } from './plates.ts';

/** The projects a person fills with the parts of a plate. */
export interface FillInput {
  source: {
    versionId: string;
    plateId: string;
    printerProfileId: string;
    requiredTags: string[];
    /** What is on the source plate. */
    objects: FillObject[];
  };
  projects: Array<{
    /** What its beds are named after, before the farm numbers it. */
    name: string;
    profile: { id: string; name: string };
    /** The objects of one set. */
    objects: FillObject[];
    /** How many sets each bed holds. */
    counts: number[];
  }>;
  by: string | null;
  at: Date;
}

export interface FilledBed {
  id: string;
  count: number;
  /** The bed's name in the project. */
  name: string;
  plateId: string;
  /** The plate's own name, which a person may have changed. */
  plateName: string;
  /** Whether the plate was made now; false for one the farm had. */
  made: boolean;
}

export interface FilledProject {
  /** The name with its number when the farm had one of the same name with another set. */
  name: string;
  /** The project's file name without its extension, which a sent bed is known by. */
  fileName: string;
  beds: FilledBed[];
}

/** A bed whose file did not come yet. */
export interface WaitingBed extends FillBed {
  id: string;
  plateId: string;
  sourceVersionId: string | null;
  madeBy: string | null;
}

/** What a plate without a version waits for: the bed the farm laid out for it. */
export interface BedOfPlate {
  /** The project's file name without its extension. */
  fileName: string;
  /** How many sets are on the bed. */
  count: number;
  /** The objects of one set. */
  objects: FillObject[];
  /** The plate its parts were taken from; null once that version is gone. */
  source: { plateId: string; plateName: string } | null;
  /** The slicer project the farm keeps, and which of its `plates` the bed is, from 1. */
  project: { sha256: string; plate: number; plates: number } | null;
}

type BedRow = Selectable<FillBedsTable> & {
  plate_name: string;
  source_plate_id: string | null;
  has_version: boolean;
};

const CONSUMER = 'fill_bed';
const PROJECT = 'project';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const times = (objects: readonly FillObject[], count: number) =>
  objects.map((object) => ({ ...object, count: object.count * count }));

/** How many of each part the objects give; null when the part of one is unknown. */
function yieldsOf(objects: readonly FillObject[]): Map<string, number> | null {
  const yields = new Map<string, number>();
  for (const { partId, count } of objects) {
    if (partId === undefined) return null;
    if (partId !== null) yields.set(partId, (yields.get(partId) ?? 0) + count);
  }
  return yields;
}

/**
 * The beds of projects the farm laid out, each with the plate its file goes to (fill the plate
 * design 6). A bed waits until its first file comes; until its plate has a version the farm keeps
 * the project too, a use of the stored file with consumer `fill_bed`.
 */
export class FillBedRepository {
  readonly #db: Kysely<Database>;
  readonly #plates: Pick<PlateRepository, 'create' | 'get'>;
  readonly #files: Pick<FileStore, 'attach' | 'detach' | 'purge'>;

  constructor(
    db: Kysely<Database>,
    plates: Pick<PlateRepository, 'create' | 'get'>,
    files: Pick<FileStore, 'attach' | 'detach' | 'purge'>,
  ) {
    this.#db = db;
    this.#plates = plates;
    this.#files = files;
  }

  /**
   * Gives every bed of the projects a plate, all of them or none. A bed that holds what the source
   * plate holds goes to that plate, one the farm laid out before to the plate it got then, one named
   * like an active plate with the same parts to that plate, and one that a plate without a version
   * waits for under another name to that plate. A project whose name is taken by
   * another set, or a bed whose name is taken by other parts, gets the next number: "Cat wand 2".
   */
  async fill(input: FillInput): Promise<FilledProject[]> {
    return this.#db.transaction().execute(async (trx) => {
      // Two requests at once would both find a name free.
      await sql`select pg_advisory_xact_lock(hashtext('fill_beds'))`.execute(trx);
      const filled: FilledProject[] = [];
      for (const project of input.projects) filled.push(await this.#project(trx, input, project));
      return filled;
    });
  }

  async #project(
    trx: Transaction<Database>,
    { source, by, at }: FillInput,
    project: FillInput['projects'][number],
  ): Promise<FilledProject> {
    const earlier = await this.#beds(trx, project.profile.id);
    const named = await trx
      .selectFrom('plates')
      .select(['id', 'name'])
      .where('printer_profile_id', '=', project.profile.id)
      .where('archived_at', 'is', null)
      .execute();
    for (let number = 1; ; number += 1) {
      const name = number === 1 ? project.name : `${project.name} ${number}`;
      const own = earlier.filter((bed) => same(bed.name, name));
      if (!own.every((bed) => sameSet(bed.objects as FillObject[], project.objects))) continue;
      const found = new Map<number, { id: string; name: string } | null>();
      let taken = false;
      for (const count of project.counts) {
        const held = times(project.objects, count);
        const before = own.find((bed) => bed.count === count);
        const bedName = fillBedName(name, count, project.profile.name);
        const plate = named.find((each) => same(each.name, bedName));
        // A plate of this printer that a person named without it.
        const short = named.find((each) => same(each.name, `${name} ×${count}`));
        if (project.profile.id === source.printerProfileId && sameSet(held, source.objects)) {
          found.set(count, named.find((each) => each.id === source.plateId) ?? null);
        } else if (before !== undefined) {
          found.set(count, { id: before.plate_id, name: before.plate_name });
        } else if (plate !== undefined && (await this.#yields(plate.id, held))) {
          found.set(count, plate);
        } else if (plate !== undefined) taken = true;
        else if (short !== undefined && (await this.#yields(short.id, held))) {
          found.set(count, short);
        } else {
          const empty = earlier.find(
            (bed) =>
              !bed.has_version &&
              bed.source_plate_id === source.plateId &&
              sameSet(times(bed.objects as FillObject[], bed.count), held),
          );
          found.set(
            count,
            empty === undefined ? null : { id: empty.plate_id, name: empty.plate_name },
          );
        }
      }
      if (taken) continue;
      const fileName = fillFileName([name, project.profile.name]);
      const beds: FilledBed[] = [];
      for (const count of project.counts) {
        const bedName = fillBedName(name, count, project.profile.name);
        const known = found.get(count) ?? null;
        const plate =
          known ??
          (await this.#plates.create(
            {
              name: bedName,
              printerProfileId: project.profile.id,
              requiredTags: source.requiredTags,
            },
            trx,
          ));
        const values = {
          source_version_id: source.versionId,
          file_name: fileName,
          objects: JSON.stringify(project.objects),
          made_by: by,
          made_at: at,
          sent_at: null,
        };
        const { id } = await trx
          .insertInto('fill_beds')
          .values({ plate_id: plate.id, name, count, ...values })
          .onConflict((conflict) =>
            conflict.columns(['plate_id', 'name', 'count']).doUpdateSet(values),
          )
          .returning('id')
          .executeTakeFirstOrThrow();
        beds.push({
          id,
          count,
          name: bedName,
          plateId: plate.id,
          plateName: plate.name,
          made: known === null,
        });
      }
      return { name, fileName, beds };
    }
  }

  /** The beds of the profile's active plates whose file did not come yet, newest first. */
  async waiting(printerProfileId: string): Promise<WaitingBed[]> {
    return (await this.#beds(this.#db, printerProfileId))
      .filter((row) => row.sent_at === null)
      .map((row) => ({
        id: row.id,
        plateId: row.plate_id,
        sourceVersionId: row.source_version_id,
        fileName: row.file_name,
        name: row.name,
        count: row.count,
        objects: row.objects as FillObject[],
        madeBy: row.made_by,
      }));
  }

  /**
   * The names of objects that a project gave others, the old ones and the new, with the parts they
   * print. Files with either may come long after the bed's own.
   */
  async aliases(): Promise<Array<{ name: string; partId: string | null }>> {
    const { rows } = await sql<{ name: string; source: string; partId: string | null }>`
      select distinct object ->> 'name' as name, object ->> 'source' as source,
        object ->> 'partId' as "partId"
      from fill_beds, jsonb_array_elements(objects) as object
      where object ? 'source' and object ? 'partId'
      order by 1 desc`.execute(this.#db);
    return rows.flatMap(({ name, source, partId }) => [
      { name, partId },
      { name: source, partId },
    ]);
  }

  /** The bed's file came: the next one goes by the slicer plate's link. */
  async markSent(id: string, at: Date): Promise<void> {
    await this.#db.updateTable('fill_beds').set({ sent_at: at }).where('id', '=', id).execute();
  }

  /** The beds of these ids, in their order; one that is gone is left out. */
  async get(ids: readonly string[]): Promise<Array<{ id: string } & FillBed>> {
    const rows = await this.#db
      .selectFrom('fill_beds')
      .select(['id', 'file_name', 'name', 'count', 'objects'])
      .where('id', 'in', [...ids])
      .execute();
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      if (row === undefined) return [];
      const { file_name: fileName, name, count } = row;
      return [{ id, fileName, name, count, objects: row.objects as FillObject[] }];
    });
  }

  /**
   * Keeps the project whose plates are these beds, in their order, for the plates that have no
   * version, in place of the one a bed had; returns those plates.
   */
  async keep(ids: readonly string[], sha256: string): Promise<string[]> {
    const { kept, released } = await this.#db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('fill_beds')
        .innerJoin('plates', 'plates.id', 'fill_beds.plate_id')
        .select(['fill_beds.id', 'fill_beds.plate_id'])
        .where('fill_beds.id', 'in', [...ids])
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('plate_versions')
                .select('plate_versions.id')
                .whereRef('plate_versions.plate_id', '=', 'plates.id'),
            ),
          ),
        )
        // The plate cannot get its first version or go before the use is written.
        .forUpdate('plates')
        .execute();
      const plateOf = new Map(rows.map((row) => [row.id, row.plate_id]));
      const kept: string[] = [];
      const released = await this.#files.detach(trx, {
        consumer: CONSUMER,
        refId: [...plateOf.keys()],
        role: PROJECT,
      });
      for (const [index, id] of ids.entries()) {
        const plateId = plateOf.get(id);
        if (plateId === undefined) continue;
        kept.push(plateId);
        await trx
          .updateTable('fill_beds')
          .set({ project_sha256: sha256, project_plate: index + 1, project_plates: ids.length })
          .where('id', '=', id)
          .execute();
        await this.#files.attach(trx, { sha256, consumer: CONSUMER, refId: id, role: PROJECT });
      }
      return { kept, released };
    });
    await this.#files.purge(released.filter((hash) => hash !== sha256));
    return kept;
  }

  /**
   * Takes the projects of a plate's beds away, as when the plate gets a version, and returns the
   * files they held; pass them to `FileStore.purge` once the transaction has committed.
   */
  async release(trx: Transaction<Database>, plateId: string): Promise<string[]> {
    const rows = await trx
      .updateTable('fill_beds')
      .set({ project_sha256: null, project_plate: null, project_plates: null })
      .where('plate_id', '=', plateId)
      .where('project_sha256', 'is not', null)
      .returning('id')
      .execute();
    return this.#files.detach(trx, { consumer: CONSUMER, refId: rows.map(({ id }) => id) });
  }

  /** The bed a plate without a version waits for, one with a project first; null for any other plate. */
  async ofPlate(plateId: string): Promise<BedOfPlate | null> {
    const row = await this.#db
      .selectFrom('fill_beds')
      .leftJoin('plate_versions', 'plate_versions.id', 'fill_beds.source_version_id')
      .leftJoin('plates as source', 'source.id', 'plate_versions.plate_id')
      .selectAll('fill_beds')
      .select(['source.id as source_plate_id', 'source.name as source_plate_name'])
      .where('fill_beds.plate_id', '=', plateId)
      .where('sent_at', 'is', null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('plate_versions as own')
              .select('own.id')
              .where('own.plate_id', '=', plateId),
          ),
        ),
      )
      .orderBy(sql`project_sha256 is null`)
      .orderBy('made_at', 'desc')
      .orderBy('fill_beds.id')
      .limit(1)
      .executeTakeFirst();
    if (row === undefined) return null;
    const { source_plate_id: sourceId, source_plate_name: sourceName } = row;
    const { project_sha256: sha256, project_plate: plate, project_plates: plates } = row;
    return {
      fileName: row.file_name,
      count: row.count,
      objects: row.objects as FillObject[],
      source:
        sourceId === null || sourceName === null
          ? null
          : { plateId: sourceId, plateName: sourceName },
      project:
        sha256 === null || plate === null || plates === null ? null : { sha256, plate, plates },
    };
  }

  #beds(db: Kysely<Database>, printerProfileId: string): Promise<BedRow[]> {
    return db
      .selectFrom('fill_beds')
      .innerJoin('plates', 'plates.id', 'fill_beds.plate_id')
      .leftJoin('plate_versions as source', 'source.id', 'fill_beds.source_version_id')
      .selectAll('fill_beds')
      .select(['plates.name as plate_name', 'source.plate_id as source_plate_id'])
      .select(({ exists, selectFrom }) =>
        exists(
          selectFrom('plate_versions')
            .select('plate_versions.id')
            .whereRef('plate_versions.plate_id', '=', 'fill_beds.plate_id'),
        )
          .$castTo<boolean>()
          .as('has_version'),
      )
      .where('plates.printer_profile_id', '=', printerProfileId)
      .where('plates.archived_at', 'is', null)
      .orderBy('fill_beds.made_at', 'desc')
      .orderBy('fill_beds.id')
      .execute();
  }

  /** Whether the plate gives the parts of the objects now. */
  async #yields(plateId: string, objects: readonly FillObject[]): Promise<boolean> {
    const plate = await this.#plates.get(plateId);
    const version =
      plate === null ? undefined : (currentVersion(plate, plate.versions) ?? plate.versions.at(-1));
    const wanted = yieldsOf(objects);
    if (version === undefined || wanted === null) return false;
    const given = Object.entries(version.yields).filter(([, count]) => count > 0);
    return (
      given.length === wanted.size && given.every(([part, count]) => wanted.get(part) === count)
    );
  }
}
