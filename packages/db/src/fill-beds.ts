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

type BedRow = Selectable<FillBedsTable> & { plate_name: string };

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
 * design 6). A bed waits until its first file comes.
 */
export class FillBedRepository {
  readonly #db: Kysely<Database>;
  readonly #plates: Pick<PlateRepository, 'create' | 'get'>;

  constructor(db: Kysely<Database>, plates: Pick<PlateRepository, 'create' | 'get'>) {
    this.#db = db;
    this.#plates = plates;
  }

  /**
   * Gives every bed of the projects a plate, all of them or none. A bed that holds what the source
   * plate holds goes to that plate, one the farm laid out before to the plate it got then, and one
   * named like an active plate with the same parts to that plate. A project whose name is taken by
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
    const earlier = (await this.#beds(trx, project.profile.id)) as BedRow[];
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
        } else found.set(count, null);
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
        await trx
          .insertInto('fill_beds')
          .values({ plate_id: plate.id, name, count, ...values })
          .onConflict((conflict) =>
            conflict.columns(['plate_id', 'name', 'count']).doUpdateSet(values),
          )
          .execute();
        beds.push({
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

  /** The bed's file came: the next one goes by the slicer plate's link. */
  async markSent(id: string, at: Date): Promise<void> {
    await this.#db.updateTable('fill_beds').set({ sent_at: at }).where('id', '=', id).execute();
  }

  #beds(db: Kysely<Database>, printerProfileId: string): Promise<BedRow[]> {
    return db
      .selectFrom('fill_beds')
      .innerJoin('plates', 'plates.id', 'fill_beds.plate_id')
      .selectAll('fill_beds')
      .select('plates.name as plate_name')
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
