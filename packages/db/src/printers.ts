import type {
  JobState,
  KlippyState,
  NeedsCheckReason,
  PrinterMode,
  PrinterPhoto,
  PrinterPlace,
  PrinterRuntime,
} from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, PrintersTable } from './database.ts';
import type { FileStore } from './files/index.ts';
import { checkPlacement, type Placement } from './places.ts';
import { lockProfile } from './printer-models.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

export interface NewPrinter {
  name: string;
  adapter: 'moonraker';
  baseUrl: string;
  apiKey: string | null;
  tags?: string[];
  /** Where the printer stands; left out or null for no place. */
  placement?: Placement | null;
  /** The printer's profile (spec 3.2b); left out or null for none. */
  profileId?: string | null;
}

/** A stored printer. The API key is never part of it; use `getSecret` where the adapter needs it. */
export interface PrinterRecord {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  place: PrinterPlace | null;
  profileId: string | null;
  /** The model of the printer's profile; null without a profile. */
  modelId: string | null;
  photo: PrinterPhoto | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastKlippy: KlippyState | null;
  finishedAt: Date | null;
  /** Temperature series keys the printer page leaves off its chart, for everyone. */
  hiddenTemperatureSeries: string[];
  /** Cameras, by name, the printer page leaves out for everyone. */
  hiddenCameras: string[];
  createdAt: Date;
}

export interface PrinterChanges {
  name?: string;
  baseUrl?: string;
  apiKey?: string | null;
  tags?: string[];
  /** A new cell, or null to take the printer out of its place. */
  placement?: Placement | null;
  /** A new profile, or null for none. */
  profileId?: string | null;
}

/** Everything the printer reducer needs to resume after a restart. */
export type StoredRuntime = PrinterRuntime;

type PrinterRow = Selectable<PrintersTable> & {
  place_name: string | null;
  model_image_id: string | null;
  model_id: string | null;
};

function toRecord(row: PrinterRow): PrinterRecord {
  return {
    id: row.id,
    name: row.name,
    adapter: row.adapter,
    baseUrl: row.base_url,
    tags: row.tags,
    place:
      row.place_id === null ||
      row.place_name === null ||
      row.place_row === null ||
      row.place_column === null
        ? null
        : { id: row.place_id, name: row.place_name, row: row.place_row, column: row.place_column },
    profileId: row.profile_id,
    modelId: row.model_id,
    photo:
      row.image_id !== null
        ? { id: row.image_id, inherited: false }
        : row.model_image_id !== null
          ? { id: row.model_image_id, inherited: true }
          : null,
    mode: row.mode as PrinterMode,
    needsCheck:
      row.needs_check_reason === null
        ? null
        : { reason: row.needs_check_reason as NeedsCheckReason },
    everConnected: row.ever_connected,
    plateCleared: row.plate_cleared,
    lastJobState: row.last_job_state as JobState | null,
    lastKlippy: row.last_klippy as KlippyState | null,
    finishedAt: row.finished_at,
    hiddenTemperatureSeries: row.hidden_temperature_series,
    hiddenCameras: row.hidden_cameras,
    createdAt: row.created_at,
  };
}

export class PrinterRepository {
  readonly #db: Kysely<Database>;
  readonly #key: Buffer;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, secretKey: Buffer, files: FileStore) {
    this.#db = db;
    this.#key = secretKey;
    this.#files = files;
  }

  /**
   * An empty key means no key. Fastify's type coercion also turns a JSON `null` into `''` for a
   * string-or-null field, so both must end up as no key rather than an encrypted empty string.
   */
  #encryptKey(apiKey: string | null): string | null {
    return apiKey === null || apiKey === '' ? null : encryptSecret(apiKey, this.#key);
  }

  async create(input: NewPrinter): Promise<PrinterRecord> {
    const id = await this.#db.transaction().execute(async (trx) => {
      const placement = input.placement ?? null;
      if (placement !== null) await checkPlacement(trx, null, placement);
      const profileId = input.profileId ?? null;
      if (profileId !== null) await lockProfile(trx, profileId);
      const row = await trx
        .insertInto('printers')
        .values({
          name: input.name,
          adapter: input.adapter,
          base_url: input.baseUrl,
          api_key_encrypted: this.#encryptKey(input.apiKey),
          tags: input.tags ?? [],
          place_id: placement?.placeId ?? null,
          place_row: placement?.row ?? null,
          place_column: placement?.column ?? null,
          profile_id: profileId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });
    const created = await this.get(id);
    if (created === null) throw new Error(`Printer ${id} vanished right after it was created`);
    return created;
  }

  #select() {
    return this.#db
      .selectFrom('printers')
      .leftJoin('places', 'places.id', 'printers.place_id')
      .leftJoin('printer_profiles', 'printer_profiles.id', 'printers.profile_id')
      .leftJoin('printer_models', 'printer_models.id', 'printer_profiles.model_id')
      .selectAll('printers')
      .select([
        'places.name as place_name',
        'printer_models.image_id as model_image_id',
        'printer_profiles.model_id as model_id',
      ]);
  }

  async list(): Promise<PrinterRecord[]> {
    const rows = await this.#select().orderBy('printers.name').execute();
    return rows.map(toRecord);
  }

  async get(id: string): Promise<PrinterRecord | null> {
    const row = await this.#select().where('printers.id', '=', id).executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  async getSecret(id: string): Promise<string | null> {
    const row = await this.#db
      .selectFrom('printers')
      .select('api_key_encrypted')
      .where('id', '=', id)
      .executeTakeFirst();
    const token = row?.api_key_encrypted ?? null;
    return token === null ? null : decryptSecret(token, this.#key);
  }

  /** Whether the printer has an API key, without decrypting it. */
  async hasSecret(id: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('printers')
      .select('api_key_encrypted')
      .where('id', '=', id)
      .executeTakeFirst();
    return (row?.api_key_encrypted ?? null) !== null;
  }

  async updateRuntime(id: string, runtime: StoredRuntime): Promise<void> {
    await this.#db
      .updateTable('printers')
      .set({
        mode: runtime.mode,
        needs_check_reason: runtime.needsCheck?.reason ?? null,
        ever_connected: runtime.everConnected,
        plate_cleared: runtime.plateCleared,
        last_job_state: runtime.lastJobState,
        last_klippy: runtime.lastKlippy,
        finished_at: runtime.finishedAt,
      })
      .where('id', '=', id)
      .execute();
  }

  /** Refuses a cell that is taken or outside its place with a `PlaceRuleError`. */
  async update(id: string, changes: PrinterChanges): Promise<void> {
    const values: Record<string, unknown> = {};
    if (changes.name !== undefined) values.name = changes.name;
    if (changes.baseUrl !== undefined) values.base_url = changes.baseUrl;
    if (changes.apiKey !== undefined) {
      values.api_key_encrypted = this.#encryptKey(changes.apiKey);
    }
    if (changes.tags !== undefined) values.tags = changes.tags;
    if (changes.placement !== undefined) {
      values.place_id = changes.placement?.placeId ?? null;
      values.place_row = changes.placement?.row ?? null;
      values.place_column = changes.placement?.column ?? null;
    }
    if (changes.profileId !== undefined) values.profile_id = changes.profileId;
    if (Object.keys(values).length === 0) return;
    await this.#db.transaction().execute(async (trx) => {
      if (changes.placement != null) await checkPlacement(trx, id, changes.placement);
      if (changes.profileId != null) await lockProfile(trx, changes.profileId);
      await trx.updateTable('printers').set(values).where('id', '=', id).execute();
    });
  }

  /** Sets the temperature series the chart leaves out, each once. False for no printer. */
  async setHiddenTemperatureSeries(id: string, series: readonly string[]): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ hidden_temperature_series: [...new Set(series)] })
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Sets the cameras, by name, the printer page leaves out, each once. False for no printer. */
  async setHiddenCameras(id: string, cameras: readonly string[]): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ hidden_cameras: [...new Set(cameras)] })
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /**
   * Sets the printer's own photo to the stored file `sha256`, or null to show its model's picture
   * again. The photo it had is released and purged unless something else shows it. False for no
   * printer; the file must be stored already, or the database refuses it.
   */
  async setPhoto(id: string, sha256: string | null): Promise<boolean> {
    const released: string[] = [];
    const found = await this.#db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable('printers')
        .set({ image_id: sha256 })
        .where('id', '=', id)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) return false;
      released.push(
        ...(await this.#files.detach(trx, { consumer: 'printer', refId: id, role: 'photo' })),
      );
      if (sha256 !== null) {
        await this.#files.attach(trx, { sha256, consumer: 'printer', refId: id, role: 'photo' });
      }
      return true;
    });
    await this.#files.purge(released);
    return found;
  }

  /**
   * Deletes the printer, its setting values and the uses its configuration versions and photo hold
   * on stored files; files nothing else uses are purged once the delete has committed.
   */
  async delete(id: string): Promise<boolean> {
    const released: string[] = [];
    const deleted = await this.#db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('setting_values')
        .where('level', '=', 'printer')
        .where('target_id', '=', id)
        .execute();
      const versions = await trx
        .selectFrom('config_versions')
        .select('id')
        .where('printer_id', '=', id)
        .execute();
      released.push(
        ...(await this.#files.detach(trx, {
          consumer: 'config_version',
          refId: versions.map((version) => String(version.id)),
          role: 'content',
        })),
        ...(await this.#files.detach(trx, { consumer: 'printer', refId: id, role: 'photo' })),
      );
      const result = await trx.deleteFrom('printers').where('id', '=', id).executeTakeFirst();
      return result.numDeletedRows > 0n;
    });
    await this.#files.purge(released);
    return deleted;
  }
}
