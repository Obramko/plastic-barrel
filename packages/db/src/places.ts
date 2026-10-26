import type { Kysely, Selectable, Transaction } from 'kysely';
import type { Database, PlacesTable } from './database.ts';

export const PLACE_KINDS = ['rack', 'table', 'floor'] as const;
/** How a place is drawn (spec 3.1a). */
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** A named spot where printers stand, with a grid of `rows` x `columns` cells (spec 3.1a). */
export interface PlaceRecord {
  id: string;
  name: string;
  kind: PlaceKind;
  rows: number;
  columns: number;
  /** Order in lists; lower comes first. */
  sort: number;
  createdAt: Date;
}

export interface NewPlace {
  name: string;
  kind: PlaceKind;
  rows: number;
  columns: number;
  /** Leave it out to put the place after every other one. */
  sort?: number;
}

export type PlaceChanges = Partial<NewPlace>;

/** A cell in a place; `row` and `column` count from 0. */
export interface Placement {
  placeId: string;
  row: number;
  column: number;
}

export type PlaceRuleCode = 'unknown_place' | 'outside' | 'occupied' | 'shrink';

/** A change that would put printers where they cannot stand. The message says why, for people. */
export class PlaceRuleError extends Error {
  readonly code: PlaceRuleCode;

  constructor(code: PlaceRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

function toRecord(row: Selectable<PlacesTable>): PlaceRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as PlaceKind,
    rows: row.rows,
    columns: row.columns,
    sort: row.sort,
    createdAt: row.created_at,
  };
}

/**
 * Checks that `printerId` (null for a new printer) may stand in the cell. The place row stays locked
 * until the transaction ends, so a concurrent placement or resize of the same place waits.
 */
export async function checkPlacement(
  trx: Transaction<Database>,
  printerId: string | null,
  placement: Placement,
): Promise<void> {
  const place = await trx
    .selectFrom('places')
    .select(['name', 'rows', 'columns'])
    .where('id', '=', placement.placeId)
    .forUpdate()
    .executeTakeFirst();
  if (place === undefined) throw new PlaceRuleError('unknown_place', 'No such place');
  if (placement.row >= place.rows || placement.column >= place.columns) {
    throw new PlaceRuleError(
      'outside',
      `${place.name} has ${place.rows} rows and ${place.columns} columns; the cell is outside it`,
    );
  }
  let taken = trx
    .selectFrom('printers')
    .select('name')
    .where('place_id', '=', placement.placeId)
    .where('place_row', '=', placement.row)
    .where('place_column', '=', placement.column);
  if (printerId !== null) taken = taken.where('id', '!=', printerId);
  const other = await taken.executeTakeFirst();
  if (other !== undefined) {
    throw new PlaceRuleError('occupied', `That cell of ${place.name} already holds ${other.name}`);
  }
}

export class PlaceRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<PlaceRecord[]> {
    const rows = await this.#db
      .selectFrom('places')
      .selectAll()
      .orderBy('sort')
      .orderBy('name')
      .orderBy('id')
      .execute();
    return rows.map(toRecord);
  }

  async get(id: string): Promise<PlaceRecord | null> {
    const row = await this.#db
      .selectFrom('places')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  async create(input: NewPlace): Promise<PlaceRecord> {
    const sort =
      input.sort ??
      ((
        await this.#db
          .selectFrom('places')
          .select((eb) => eb.fn.max('sort').as('last'))
          .executeTakeFirst()
      )?.last ?? -1) + 1;
    const row = await this.#db
      .insertInto('places')
      .values({
        name: input.name,
        kind: input.kind,
        rows: input.rows,
        columns: input.columns,
        sort,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRecord(row);
  }

  /**
   * Changes a place; null when there is none. Shrinking it under a printer is refused, so no printer
   * ends up outside its place.
   */
  async update(id: string, changes: PlaceChanges): Promise<PlaceRecord | null> {
    return this.#db.transaction().execute(async (trx) => {
      const place = await trx
        .selectFrom('places')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (place === undefined) return null;
      const rows = changes.rows ?? place.rows;
      const columns = changes.columns ?? place.columns;
      const outside = await trx
        .selectFrom('printers')
        .select('name')
        .where('place_id', '=', id)
        .where((eb) => eb.or([eb('place_row', '>=', rows), eb('place_column', '>=', columns)]))
        .orderBy('name')
        .execute();
      if (outside.length > 0) {
        throw new PlaceRuleError(
          'shrink',
          `${outside.map((printer) => printer.name).join(', ')} would be outside ${place.name}; move them first`,
        );
      }
      const values: Partial<Selectable<PlacesTable>> = {};
      if (changes.name !== undefined) values.name = changes.name;
      if (changes.kind !== undefined) values.kind = changes.kind;
      if (changes.rows !== undefined) values.rows = changes.rows;
      if (changes.columns !== undefined) values.columns = changes.columns;
      if (changes.sort !== undefined) values.sort = changes.sort;
      if (Object.keys(values).length === 0) return toRecord(place);
      const row = await trx
        .updateTable('places')
        .set(values)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    });
  }

  /** Deletes a place; its printers stay and have no place. False when there was none. */
  async delete(id: string): Promise<boolean> {
    return this.#db.transaction().execute(async (trx) => {
      // The place first, then its printers: the order checkPlacement takes them in, so a delete and
      // a move into the same place wait for each other instead of deadlocking.
      const place = await trx
        .selectFrom('places')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (place === undefined) return false;
      await trx
        .updateTable('printers')
        .set({ place_id: null, place_row: null, place_column: null })
        .where('place_id', '=', id)
        .execute();
      const result = await trx.deleteFrom('places').where('id', '=', id).executeTakeFirst();
      return result.numDeletedRows > 0n;
    });
  }
}
