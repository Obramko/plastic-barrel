import type { Kysely, Selectable, Transaction } from 'kysely';
import type { Database, SlicerPlateLinksTable } from './database.ts';

/** What names a plate of a slicer project: the address's printer profile, the project and the plate. */
export interface SlicerPlateKey {
  printerProfileId: string;
  projectName: string;
  /** The plate's name when the person named it in the slicer, otherwise its number as `#1`. */
  plateKey: string;
}

/** A slicer plate linked to a farm plate (OrcaSlicer plugin design, release 2). */
export interface SlicerPlateLink extends SlicerPlateKey {
  id: string;
  plateId: string;
  plateName: string;
  madeBy: string | null;
  madeAt: Date;
  updatedAt: Date;
}

type Db = Kysely<Database> | Transaction<Database>;

function toLink(row: Selectable<SlicerPlateLinksTable> & { plate_name: string }): SlicerPlateLink {
  return {
    id: row.id,
    printerProfileId: row.printer_profile_id,
    projectName: row.project_name,
    plateKey: row.plate_key,
    // The select joins `plates` and keeps `kind = 'plate'`, so a link that reaches here names a plate.
    plateId: row.plate_id as string,
    plateName: row.plate_name,
    madeBy: row.made_by,
    madeAt: row.made_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Links of slicer plates to farm plates: one per profile, project and plate key. A link goes with its
 * plate or its profile and outlives the person who made it.
 */
export class SlicerPlateLinkRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  #select(db: Db) {
    return db
      .selectFrom('slicer_plate_links')
      .innerJoin('plates', 'plates.id', 'slicer_plate_links.plate_id')
      .where('slicer_plate_links.kind', '=', 'plate')
      .selectAll('slicer_plate_links')
      .select('plates.name as plate_name');
  }

  async find(key: SlicerPlateKey, db: Db = this.#db): Promise<SlicerPlateLink | null> {
    const row = await this.#select(db)
      .where('slicer_plate_links.printer_profile_id', '=', key.printerProfileId)
      .where('slicer_plate_links.project_name', '=', key.projectName)
      .where('slicer_plate_links.plate_key', '=', key.plateKey)
      .executeTakeFirst();
    return row === undefined ? null : toLink(row);
  }

  async get(id: string): Promise<SlicerPlateLink | null> {
    const row = await this.#select(this.#db)
      .where('slicer_plate_links.id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toLink(row);
  }

  /** The links to a plate, oldest first. */
  async listByPlate(plateId: string): Promise<SlicerPlateLink[]> {
    const rows = await this.#select(this.#db)
      .where('slicer_plate_links.plate_id', '=', plateId)
      .orderBy('slicer_plate_links.made_at')
      .orderBy('slicer_plate_links.id')
      .execute();
    return rows.map(toLink);
  }

  /** Links the slicer plate to a farm plate, or moves its link there; `at` is when. */
  async put(
    key: SlicerPlateKey,
    plateId: string,
    by: string | null,
    at: Date,
    db: Db = this.#db,
  ): Promise<SlicerPlateLink> {
    await db
      .insertInto('slicer_plate_links')
      .values({
        printer_profile_id: key.printerProfileId,
        project_name: key.projectName,
        plate_key: key.plateKey,
        plate_id: plateId,
        made_by: by,
        made_at: at,
        updated_at: at,
      })
      .onConflict((conflict) =>
        conflict.columns(['printer_profile_id', 'project_name', 'plate_key']).doUpdateSet({
          plate_id: plateId,
          kind: 'plate',
          one_off_printer_id: null,
          made_by: by,
          updated_at: at,
        }),
      )
      .execute();
    const link = await this.find(key, db);
    if (link === null) throw new Error('A slicer plate link vanished as it was made');
    return link;
  }

  /** Removes a link; false when there was none. */
  async remove(id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('slicer_plate_links')
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
