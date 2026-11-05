import type { PowerSource } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, PowerSourcesTable } from './database.ts';

export interface NewPowerSource {
  locationId: string;
  name: string;
  capacity: number;
}

/** A source stays in its location, so only its name and capacity change. */
export type PowerSourceChanges = Partial<{ name: string; capacity: number }>;

export type PowerSourceRuleCode =
  | 'in_use'
  | 'unknown_location'
  | 'unknown_power_source'
  | 'other_location';

/** A change that would leave a printer without its source or draw from another location's. */
export class PowerSourceRuleError extends Error {
  readonly code: PowerSourceRuleCode;
  /** For `in_use`: how many printers draw from the source, their own or through a place or location. */
  readonly printers: number;

  constructor(code: PowerSourceRuleCode, message: string, printers = 0) {
    super(message);
    this.code = code;
    this.printers = printers;
  }
}

function toPowerSource(row: Selectable<PowerSourcesTable>): PowerSource {
  return { id: row.id, locationId: row.location_id, name: row.name, capacity: row.capacity };
}

/**
 * Checks that whatever stands in `locationId` may draw from the source: it must be one of that
 * location's. The source row stays locked until the transaction ends, so a delete of the source
 * waits for the change to be saved.
 */
export async function checkSourceIn(
  trx: Transaction<Database>,
  powerSourceId: string,
  locationId: string,
): Promise<void> {
  const source = await trx
    .selectFrom('power_sources')
    .select(['name', 'location_id'])
    .where('id', '=', powerSourceId)
    .forShare()
    .executeTakeFirst();
  if (source === undefined) {
    throw new PowerSourceRuleError('unknown_power_source', 'No such power source');
  }
  if (source.location_id !== locationId) {
    throw new PowerSourceRuleError('other_location', `${source.name} is in another location`);
  }
}

/**
 * Checks that a printer standing in `placeId` (null for no place, which is the default location)
 * may draw from the source. The source row stays locked until the transaction ends, so a delete of
 * the source waits for the printer to be saved.
 */
export async function checkPowerSource(
  trx: Transaction<Database>,
  powerSourceId: string,
  placeId: string | null,
): Promise<void> {
  const source = await trx
    .selectFrom('power_sources')
    .select(['name', 'location_id'])
    .where('id', '=', powerSourceId)
    .forShare()
    .executeTakeFirst();
  if (source === undefined) {
    throw new PowerSourceRuleError('unknown_power_source', 'No such power source');
  }
  const printerLocation = await trx
    .selectFrom('locations')
    .select('id')
    .where((eb) =>
      placeId === null
        ? eb('is_default', '=', true)
        : eb('id', '=', eb.selectFrom('places').select('location_id').where('id', '=', placeId)),
    )
    .executeTakeFirst();
  if (printerLocation?.id !== source.location_id) {
    throw new PowerSourceRuleError(
      'other_location',
      `${source.name} is in another location than the printer`,
    );
  }
}

export class PowerSourceRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<PowerSource[]> {
    const rows = await this.#db
      .selectFrom('power_sources')
      .selectAll()
      .orderBy('name')
      .orderBy('id')
      .execute();
    return rows.map(toPowerSource);
  }

  async get(id: string): Promise<PowerSource | null> {
    const row = await this.#db
      .selectFrom('power_sources')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toPowerSource(row);
  }

  /** Refuses a location that does not exist with a `PowerSourceRuleError`. */
  async create(input: NewPowerSource): Promise<PowerSource> {
    return this.#db.transaction().execute(async (trx) => {
      const location = await trx
        .selectFrom('locations')
        .select('id')
        .where('id', '=', input.locationId)
        .forShare()
        .executeTakeFirst();
      if (location === undefined) {
        throw new PowerSourceRuleError('unknown_location', 'No such location');
      }
      const row = await trx
        .insertInto('power_sources')
        .values({ location_id: input.locationId, name: input.name, capacity: input.capacity })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toPowerSource(row);
    });
  }

  /** Changes a source; null when there is none. */
  async update(id: string, changes: PowerSourceChanges): Promise<PowerSource | null> {
    const values: Partial<Selectable<PowerSourcesTable>> = {};
    if (changes.name !== undefined) values.name = changes.name;
    if (changes.capacity !== undefined) values.capacity = changes.capacity;
    if (Object.keys(values).length === 0) return this.get(id);
    const row = await this.#db
      .updateTable('power_sources')
      .set(values)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toPowerSource(row);
  }

  /**
   * Deletes a source. One that a printer, a place or a location is set to is refused, so no printer
   * loses its limit unnoticed; the refusal counts the printers that draw from it. Deleting one that
   * does not exist does nothing.
   */
  async remove(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const source = await trx
        .selectFrom('power_sources')
        .select('name')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (source === undefined) return;
      const [own, places, locations] = await Promise.all(
        (['printers', 'places', 'locations'] as const).map((table) =>
          trx
            .selectFrom(table)
            .select((eb) => eb.fn.countAll<string>().as('count'))
            .where('power_source_id', '=', id)
            .executeTakeFirstOrThrow(),
        ),
      );
      if ([own, places, locations].some((row) => Number(row?.count) > 0)) {
        const drawing = await trx
          .selectFrom('printers')
          .leftJoin('places', 'places.id', 'printers.place_id')
          .innerJoin('locations', (join) =>
            join.on(
              sql<boolean>`locations.id = coalesce(places.location_id, (select id from locations where is_default))`,
            ),
          )
          .select((eb) => eb.fn.countAll<string>().as('count'))
          .where('printers.archived_at', 'is', null)
          .where(
            sql<string>`coalesce(printers.power_source_id, places.power_source_id, locations.power_source_id)`,
            '=',
            id,
          )
          .executeTakeFirstOrThrow();
        const printers = Number(drawing.count);
        throw new PowerSourceRuleError(
          'in_use',
          `${source.name} is still set on ${printers} printers, a place or the location; give them another source first`,
          printers,
        );
      }
      await trx.deleteFrom('power_sources').where('id', '=', id).execute();
    });
  }
}
