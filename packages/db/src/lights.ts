import type {
  LightDescriptor,
  LightKind,
  LightLevel,
  LightParams,
  LightTuning,
  SharedLight,
} from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SharedLightsTable } from './database.ts';

/** What describes a light: a printer model, a printer profile or one printer. */
export type LightOwnerKind = 'model' | 'profile' | 'printer';

/** A descriptor with what it belongs to. */
export interface StoredDescriptor {
  ownerKind: LightOwnerKind;
  ownerId: string;
  descriptor: LightDescriptor;
}

/** A light in a manual mode; a light without one is in auto. */
export interface StoredLightMode {
  lightId: string;
  mode: 'on' | 'off';
  level: LightLevel | null;
}

/** A shared light without its id, as it is created or changed. */
export type SharedLightInput = Omit<SharedLight, 'id'>;

const OWNER_COLUMN = { model: 'model_id', profile: 'profile_id', printer: 'printer_id' } as const;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function toShared(row: Selectable<SharedLightsTable>, printerIds: string[]): SharedLight {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as LightKind,
    params: asRecord(row.params) as LightParams,
    cameras: row.cameras,
    tuning: asRecord(row.tuning) as Partial<LightTuning>,
    printerIds,
    drivingPrinterId: row.driving_printer_id,
  };
}

/**
 * The printer that owns an own light's id (`<printer id>:<name>`), or null for a shared light,
 * whose id is its record id.
 */
export function ownLightPrinter(lightId: string): string | null {
  const colon = lightId.indexOf(':');
  return colon < 0 ? null : lightId.slice(0, colon);
}

/** Lights: descriptors on models, profiles and printers, shared lights, and manual modes. */
export class LightRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every descriptor of every owner, in the order each owner saved them. */
  async descriptors(): Promise<StoredDescriptor[]> {
    const rows = await this.#db
      .selectFrom('light_descriptors')
      .selectAll()
      .orderBy('position')
      .execute();
    return rows.map((row) => {
      const ownerKind: LightOwnerKind =
        row.model_id !== null ? 'model' : row.profile_id !== null ? 'profile' : 'printer';
      return {
        ownerKind,
        ownerId: (row.model_id ?? row.profile_id ?? row.printer_id) as string,
        descriptor: {
          name: row.name,
          kind: row.kind as LightKind,
          params: asRecord(row.params) as LightParams,
          cameras: row.cameras,
          disabled: row.disabled,
          tuning: asRecord(row.tuning) as Partial<LightTuning>,
        },
      };
    });
  }

  async descriptorsOf(kind: LightOwnerKind, ownerId: string): Promise<LightDescriptor[]> {
    return (await this.descriptors())
      .filter((stored) => stored.ownerKind === kind && stored.ownerId === ownerId)
      .map((stored) => stored.descriptor);
  }

  /** Replaces every descriptor of one owner with these, in this order. */
  async setDescriptors(
    kind: LightOwnerKind,
    ownerId: string,
    descriptors: LightDescriptor[],
  ): Promise<void> {
    const column = OWNER_COLUMN[kind];
    await this.#db.transaction().execute(async (trx) => {
      await trx.deleteFrom('light_descriptors').where(column, '=', ownerId).execute();
      if (descriptors.length === 0) return;
      await trx
        .insertInto('light_descriptors')
        .values(
          descriptors.map((descriptor, position) => ({
            [column]: ownerId,
            position,
            name: descriptor.name,
            kind: descriptor.kind,
            params: JSON.stringify(descriptor.params),
            cameras: descriptor.cameras,
            disabled: descriptor.disabled,
            tuning: JSON.stringify(descriptor.tuning),
          })),
        )
        .execute();
    });
  }

  async sharedLights(): Promise<SharedLight[]> {
    const rows = await this.#db.selectFrom('shared_lights').selectAll().orderBy('name').execute();
    const links = await this.#db
      .selectFrom('shared_light_printers')
      .selectAll()
      .orderBy('printer_id')
      .execute();
    return rows.map((row) =>
      toShared(
        row,
        links.filter((link) => link.light_id === row.id).map((link) => link.printer_id),
      ),
    );
  }

  async sharedLight(id: string): Promise<SharedLight | null> {
    return (await this.sharedLights()).find((light) => light.id === id) ?? null;
  }

  async createShared(input: SharedLightInput): Promise<SharedLight> {
    const id = await this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('shared_lights')
        .values(this.#sharedValues(input))
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.#link(trx, row.id, input.printerIds);
      return row.id;
    });
    return (await this.sharedLight(id)) as SharedLight;
  }

  /** Changes a shared light as a whole; null when there is none. */
  async updateShared(id: string, input: SharedLightInput): Promise<SharedLight | null> {
    const found = await this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('shared_lights')
        .set(this.#sharedValues(input))
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) return false;
      await trx.deleteFrom('shared_light_printers').where('light_id', '=', id).execute();
      await this.#link(trx, id, input.printerIds);
      return true;
    });
    return found ? this.sharedLight(id) : null;
  }

  /** Deletes a shared light, its printers and its mode; false when there was none. */
  async removeShared(id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('shared_lights')
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async modes(): Promise<StoredLightMode[]> {
    const rows = await this.#db.selectFrom('light_modes').selectAll().orderBy('light_id').execute();
    return rows.map((row) => ({
      lightId: row.light_id,
      mode: row.mode as 'on' | 'off',
      level: row.level === null ? null : (row.level as LightLevel),
    }));
  }

  /** Keeps a manual mode, or forgets it for `auto`. */
  async setMode(
    lightId: string,
    mode: 'auto' | 'on' | 'off',
    level: LightLevel | null,
    by: string | null,
    at: Date,
  ): Promise<void> {
    if (mode === 'auto') {
      await this.#db.deleteFrom('light_modes').where('light_id', '=', lightId).execute();
      return;
    }
    const printerId = ownLightPrinter(lightId);
    await this.#db
      .insertInto('light_modes')
      .values({
        light_id: lightId,
        printer_id: printerId,
        shared_light_id: printerId === null ? lightId : null,
        mode,
        level: level === null ? null : JSON.stringify(level),
        changed_at: at,
        changed_by: by,
      })
      .onConflict((oc) =>
        oc.column('light_id').doUpdateSet({
          mode,
          level: level === null ? null : JSON.stringify(level),
          changed_at: at,
          changed_by: by,
        }),
      )
      .execute();
  }

  #sharedValues(input: SharedLightInput) {
    return {
      name: input.name,
      kind: input.kind,
      params: JSON.stringify(input.params),
      cameras: input.cameras,
      tuning: JSON.stringify(input.tuning),
      driving_printer_id: input.drivingPrinterId,
    };
  }

  async #link(
    trx: Kysely<Database>,
    lightId: string,
    printerIds: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(printerIds)];
    if (unique.length === 0) return;
    await trx
      .insertInto('shared_light_printers')
      .values(unique.map((printerId) => ({ light_id: lightId, printer_id: printerId })))
      .execute();
  }
}
