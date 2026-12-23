import {
  conditionsToJson,
  fromLegacy,
  type GroupPick,
  type Location,
  PRESET_COLOURS,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, LocationsTable } from './database.ts';
import { checkSourceIn } from './power-sources.ts';
import { liftBlocksOn } from './print-blocks.ts';

/** A location as stored, with the power source its printers fall back to. */
export interface LocationRecord extends Location {
  /** The source of the location's printers that have none of their own or of their place; null for none. */
  powerSourceId: string | null;
  /** When a print last started on a printer in service there (spec 4.8.10); null before the first. */
  lastPrintStartAt: Date | null;
}

export interface NewLocation {
  name: string;
  timeZone: string | null;
}

export type LocationChanges = Partial<{
  name: string;
  timeZone: string | null;
  sort: number;
  /** One of the location's own power sources, or null for none. */
  powerSourceId: string | null;
}>;

export type LocationRuleCode = 'has_places' | 'is_default' | 'power_in_use';

/** A change that would leave places without a location or the farm without its default one. */
export class LocationRuleError extends Error {
  readonly code: LocationRuleCode;

  constructor(code: LocationRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

function toLocation(row: Selectable<LocationsTable>): LocationRecord {
  return {
    id: row.id,
    name: row.name,
    timeZone: row.time_zone,
    isDefault: row.is_default,
    sort: row.sort,
    lastVisitAt: row.last_visit_at,
    powerSourceId: row.power_source_id,
    lastPrintStartAt: row.last_print_start_at,
  };
}

export class LocationRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<LocationRecord[]> {
    const rows = await this.#db
      .selectFrom('locations')
      .selectAll()
      .orderBy('sort')
      .orderBy('name')
      .orderBy('id')
      .execute();
    return rows.map(toLocation);
  }

  async get(id: string): Promise<LocationRecord | null> {
    const row = await this.#db
      .selectFrom('locations')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toLocation(row);
  }

  /** The default location; the migration creates it and it can never be deleted. */
  async default(): Promise<LocationRecord> {
    const row = await this.#db
      .selectFrom('locations')
      .selectAll()
      .where('is_default', '=', true)
      .executeTakeFirstOrThrow();
    return toLocation(row);
  }

  /** Adds a location after every other one. */
  async create(input: NewLocation): Promise<LocationRecord> {
    const last = await this.#db
      .selectFrom('locations')
      .select((eb) => eb.fn.max('sort').as('last'))
      .executeTakeFirst();
    const row = await this.#db.transaction().execute(async (trx) => {
      const added = await trx
        .insertInto('locations')
        .values({ name: input.name, time_zone: input.timeZone, sort: (last?.last ?? -1) + 1 })
        .returningAll()
        .executeTakeFirstOrThrow();
      // Manual, Day, Night and The rest, in this order (scheduler rethink spec 4.4).
      const queues = await trx
        .insertInto('queues')
        .values([
          { location_id: added.id, preset: 'manual', position: 0, colour: PRESET_COLOURS.manual },
          {
            location_id: added.id,
            preset: 'day',
            position: 1,
            conditions: JSON.stringify(
              conditionsToJson(fromLegacy({ ends: 'here', spoolLasts: false })),
            ),
            colour: PRESET_COLOURS.day,
          },
          {
            location_id: added.id,
            preset: 'night',
            position: 2,
            conditions: JSON.stringify(
              conditionsToJson(fromLegacy({ ends: 'away', spoolLasts: true })),
            ),
            colour: PRESET_COLOURS.night,
          },
          { location_id: added.id, preset: 'rest', position: 3, colour: PRESET_COLOURS.rest },
        ])
        .returning(['id', 'preset'])
        .execute();
      // At night an idle printer costs more than the order of parts (order dates spec).
      await trx
        .insertInto('setting_values')
        .values(
          queues
            .filter((queue) => queue.preset === 'night')
            .map((queue) => ({
              level: 'queue' as const,
              target_id: queue.id,
              key: 'groupPick',
              value: JSON.stringify('least_idle' satisfies GroupPick),
              updated_at: sql<Date>`now()`,
            })),
        )
        .execute();
      return added;
    });
    return toLocation(row);
  }

  /**
   * Changes a location; null when there is none. A power source of another location is refused
   * with a `PowerSourceRuleError`.
   */
  async update(id: string, changes: LocationChanges): Promise<LocationRecord | null> {
    const values: Partial<Selectable<LocationsTable>> = {};
    if (changes.name !== undefined) values.name = changes.name;
    if (changes.timeZone !== undefined) values.time_zone = changes.timeZone;
    if (changes.sort !== undefined) values.sort = changes.sort;
    if (changes.powerSourceId !== undefined) values.power_source_id = changes.powerSourceId;
    if (Object.keys(values).length === 0) return this.get(id);
    return this.#db.transaction().execute(async (trx) => {
      if (changes.powerSourceId != null) await checkSourceIn(trx, changes.powerSourceId, id);
      const row = await trx
        .updateTable('locations')
        .set(values)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      return row === undefined ? null : toLocation(row);
    });
  }

  /**
   * Deletes a location. The default location and a location that still has places are refused, so
   * no place and no printer is left without one, and so is one whose power source a printer
   * elsewhere still uses. Its setting values, those of its queues and its power sources go with it, and the print blocks on
   * it are lifted at `now`. Answers the ids of the blocks lifted; deleting one that does not exist
   * does nothing.
   */
  async remove(id: string, now: Date): Promise<string[]> {
    return this.#db.transaction().execute(async (trx) => {
      const location = await trx
        .selectFrom('locations')
        .select(['name', 'is_default'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (location === undefined) return [];
      if (location.is_default) {
        throw new LocationRuleError('is_default', 'The default location cannot be deleted');
      }
      const place = await trx
        .selectFrom('places')
        .select('name')
        .where('location_id', '=', id)
        .orderBy('name')
        .executeTakeFirst();
      if (place !== undefined) {
        throw new LocationRuleError(
          'has_places',
          `${location.name} still has places, such as ${place.name}; move or delete them first`,
        );
      }
      const powered = await trx
        .selectFrom('printers')
        .innerJoin('power_sources', 'power_sources.id', 'printers.power_source_id')
        .select(['printers.name as printer', 'power_sources.name as source'])
        .where('power_sources.location_id', '=', id)
        .orderBy('printers.name')
        .executeTakeFirst();
      if (powered !== undefined) {
        throw new LocationRuleError(
          'power_in_use',
          `${powered.printer} still uses ${powered.source} of ${location.name}; give it another power source first`,
        );
      }
      await trx
        .deleteFrom('setting_values')
        .where((eb) =>
          eb.or([
            eb.and([eb('level', '=', 'location'), eb('target_id', '=', id)]),
            eb.and([
              eb('level', '=', 'queue'),
              eb(
                'target_id',
                'in',
                eb.selectFrom('queues').select('id').where('location_id', '=', id),
              ),
            ]),
          ]),
        )
        .execute();
      const lifted = await liftBlocksOn(trx, { id }, now);
      await trx.deleteFrom('locations').where('id', '=', id).execute();
      return lifted;
    });
  }

  async saveLastPrintStartAt(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('locations')
      .set({ last_print_start_at: at })
      .where('id', '=', id)
      .execute();
  }

  async saveLastVisitAt(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('locations')
      .set({ last_visit_at: at })
      .where('id', '=', id)
      .execute();
  }
}
