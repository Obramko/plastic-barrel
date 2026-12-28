import type {
  ArmedRestart,
  ControlVia,
  CurrentPause,
  EmptyBy,
  EmptyMark,
  JobState,
  KlipperRestartKind,
  KlippyState,
  ManualByControl,
  ManualFilament,
  NeedsCheckReason,
  PauseCause,
  PrinterLocation,
  PrinterMode,
  PrinterPhoto,
  PrinterPlace,
  PrinterPower,
  PrinterRuntime,
  RepairReason,
  RepairRecord,
  StoredTool,
  UntrackedEntry,
  UntrackedFilament,
} from '@plastic-barrel/core';
import { PRESET_COLOURS } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, PrintersTable } from './database.ts';
import type { FileStore } from './files/index.ts';
import { checkPlacement, type Placement } from './places.ts';
import { checkPowerSource } from './power-sources.ts';
import { hasOpenBlock, liftOpenBlocks, liftPrinterBlocks } from './print-blocks.ts';
import { copyFileRecords } from './printer-files.ts';
import { lockPrinterProfile } from './printer-models.ts';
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
  /** The power source the printer draws from; left out or null for none, which means no limit. */
  powerSourceId?: string | null;
}

/** A stored printer. The API key is never part of it; use `getSecret` where the adapter needs it. */
export interface PrinterRecord {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  place: PrinterPlace | null;
  /** The location of the printer's place; the default location for a printer without a place. */
  location: PrinterLocation;
  /** The printer's power source, its own or its place's or location's; null without one. */
  power: Omit<PrinterPower, 'cost'> | null;
  profileId: string | null;
  /** The model of the printer's profile; null without a profile. */
  modelId: string | null;
  photo: PrinterPhoto | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastJobFile: string | null;
  lastKlippy: KlippyState | null;
  finishedAt: Date | null;
  pause: CurrentPause | null;
  manualBy: ManualByControl | null;
  /** The printer's latest repair; null when none is known. */
  repair: RepairRecord | null;
  lastControlAt: Date | null;
  /** A restart armed to run once the printer is free (F208); null for none. */
  restartAfterPrint: ArmedRestart | null;
  /** The filament ran out while the printer printed on (F213 design 4.5); no print starts. */
  filamentOut: boolean;
  /** The head it ran out on; null for the whole printer. */
  filamentOutTool: number | null;
  /** The head each filament sensor watches, by the sensor's name. */
  sensorTools: Record<string, number>;
  /** The printer is empty (untracked filament design 6); null when not. */
  emptied: EmptyMark | null;
  /** Temperature series keys the printer page leaves off its chart, for everyone. */
  hiddenTemperatureSeries: string[];
  /** Cameras, by name, the printer page leaves out for everyone. */
  hiddenCameras: string[];
  /** A filament a person entered by hand (I18); null for none. */
  manualFilament: ManualFilament | null;
  /** The Spoolman spool last active on the printer; null for none. */
  spoolmanSpoolId: string | null;
  /** Filament without tracking (untracked filament design 7); null for none. */
  untracked: UntrackedFilament | null;
  /** The list `untracked` held last; null before the first. */
  untrackedLast: UntrackedEntry[] | null;
  /** What each tool of a printer with tool macros holds, in tool order; empty on any other. */
  tools: StoredTool[];
  /** The printer whose `gcodes` folder this one shares; null for a folder of its own. */
  filesFromPrinterId: string | null;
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
  /** A new power source, or null for none. It must be in the printer's location. */
  powerSourceId?: string | null;
  /** The printer whose `gcodes` folder this one shares, or null for a folder of its own. */
  filesFromPrinterId?: string | null;
  /** The head each filament sensor watches, by the sensor's name, in place of what was kept. */
  sensorTools?: Record<string, number>;
}

/** Everything the printer reducer needs to resume after a restart. */
export type StoredRuntime = PrinterRuntime;

type PrinterRow = Selectable<PrintersTable> & {
  place_name: string | null;
  location_id: string;
  location_name: string;
  effective_source_id: string | null;
  power_source_name: string | null;
  place_source_id: string | null;
  model_image_id: string | null;
  model_id: string | null;
  tools: ToolRow[] | null;
};

/** A row of `printer_tools` as JSON, its times as text. */
interface ToolRow {
  tool: number;
  spool_id: string | null;
  reported_spool_id: string | null;
  untracked: unknown;
  untracked_last: unknown;
  empty_since: string | null;
  empty_by: string | null;
  empty_sensor_seen: boolean;
}

/** Filament without tracking as the column keeps it, with its times as dates. */
function untrackedOf(stored: unknown): UntrackedFilament | null {
  if (stored === null || stored === undefined) return null;
  const value = stored as { since: string; changedAt: string; entries: UntrackedEntry[] };
  return {
    since: new Date(value.since),
    changedAt: new Date(value.changedAt),
    entries: value.entries,
  };
}

/** The same as the column takes it. */
function untrackedJson(untracked: UntrackedFilament | null): string | null {
  if (untracked === null) return null;
  return JSON.stringify({
    since: untracked.since.toISOString(),
    changedAt: untracked.changedAt.toISOString(),
    entries: untracked.entries,
  });
}

function toolOf(row: ToolRow): StoredTool {
  return {
    tool: row.tool,
    spoolId: row.spool_id,
    reported: row.reported_spool_id,
    untracked: untrackedOf(row.untracked),
    untrackedLast: (row.untracked_last ?? null) as UntrackedEntry[] | null,
    empty:
      row.empty_since === null || row.empty_by === null
        ? null
        : {
            since: new Date(row.empty_since),
            by: row.empty_by as EmptyBy,
            ...(row.empty_sensor_seen ? { sensorSeenEmpty: true } : {}),
          },
  };
}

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
    location: { id: row.location_id, name: row.location_name },
    power:
      row.effective_source_id === null || row.power_source_name === null
        ? null
        : {
            sourceId: row.effective_source_id,
            sourceName: row.power_source_name,
            from:
              row.power_source_id !== null
                ? 'printer'
                : row.place_source_id !== null
                  ? 'place'
                  : 'location',
          },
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
    lastJobFile: row.last_job_file,
    lastKlippy: row.last_klippy as KlippyState | null,
    finishedAt: row.finished_at,
    pause:
      row.paused_at === null
        ? null
        : {
            since: row.paused_at,
            cause: row.pause_cause as PauseCause | null,
            filename: row.pause_filename,
            printDurationS: row.pause_print_duration_s,
          },
    manualBy:
      row.manual_since === null || row.manual_via === null || row.manual_action === null
        ? null
        : {
            userId: row.manual_by_user_id,
            name: row.manual_by_name,
            via: row.manual_via as ControlVia,
            action: row.manual_action,
            since: row.manual_since,
            reminded: row.manual_reminded,
          },
    lastControlAt: row.last_control_at,
    restartAfterPrint:
      row.restart_after_print_kind === null || row.restart_after_print_since === null
        ? null
        : {
            kind: row.restart_after_print_kind as KlipperRestartKind,
            userId: row.restart_after_print_by_user_id,
            name: row.restart_after_print_by_name,
            since: row.restart_after_print_since,
          },
    filamentOut: row.filament_out,
    filamentOutTool: row.filament_out_tool,
    sensorTools: row.sensor_tools as Record<string, number>,
    emptied:
      row.empty_since === null || row.empty_by === null
        ? null
        : {
            since: row.empty_since,
            by: row.empty_by as EmptyBy,
            sensorSeenEmpty: row.empty_sensor_seen,
          },
    repair:
      row.repair_since === null || row.repair_via === null
        ? null
        : {
            since: row.repair_since,
            userId: row.repair_by_user_id,
            name: row.repair_by_name,
            via: row.repair_via as RepairRecord['via'],
            reasons: row.repair_reasons as RepairReason[],
            note: row.repair_note,
          },
    hiddenTemperatureSeries: row.hidden_temperature_series,
    hiddenCameras: row.hidden_cameras,
    manualFilament: (row.manual_filament ?? null) as ManualFilament | null,
    spoolmanSpoolId: row.spoolman_spool_id,
    untracked: untrackedOf(row.untracked_filament),
    untrackedLast: (row.untracked_filament_last ?? null) as UntrackedEntry[] | null,
    tools: (row.tools ?? []).map(toolOf),
    filesFromPrinterId: row.files_from_printer_id,
    createdAt: row.created_at,
  };
}

function toArchived(row: {
  id: string;
  name: string;
  archived_at: Date | null;
  archived_from: unknown;
  image_id: string | null;
  model_name: string | null;
  model_image_id: string | null;
}): ArchivedPrinter {
  return {
    id: row.id,
    name: row.name,
    modelName: row.model_name,
    imageId: row.image_id ?? row.model_image_id,
    archivedAt: row.archived_at as Date,
    archivedFrom: (row.archived_from ?? null) as ArchivedFrom | null,
  };
}

export type PrinterRuleCode =
  | 'has_blocks'
  | 'folder_self'
  | 'folder_gone'
  | 'folder_not_own'
  | 'folder_in_use';

/** A change the printer's records forbid. The message says why, for people. */
export class PrinterRuleError extends Error {
  readonly code: PrinterRuleCode;

  constructor(code: PrinterRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Another active printer has the name, ignoring case and outer spaces. */
export class NameTakenError extends Error {
  constructor(name: string) {
    super(`A printer named ${name} exists already`);
  }
}

/** Runs `work`, turning a clash with another active printer's name into a `NameTakenError`. */
async function namingOrThrow<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === 'printers_active_name_unique'
    ) {
      throw new NameTakenError(name);
    }
    throw error;
  }
}

/**
 * Checks that a printer may take its files from `ownerId`, which holds the folder as its own, then
 * gives the owner the printer's records. The rows are locked in one order, so that two changes at
 * once cannot make a chain.
 */
async function joinFolder(trx: Kysely<Database>, id: string, ownerId: string): Promise<void> {
  if (ownerId === id) {
    throw new PrinterRuleError('folder_self', 'A printer cannot take its files from itself');
  }
  const rows = await trx
    .selectFrom('printers')
    .select(['id', 'archived_at', 'files_from_printer_id'])
    .where('id', 'in', [id, ownerId])
    .orderBy('id')
    .forUpdate()
    .execute();
  const owner = rows.find((row) => row.id === ownerId);
  if (owner === undefined || owner.archived_at !== null) {
    throw new PrinterRuleError('folder_gone', 'That printer is not on the farm');
  }
  if (owner.files_from_printer_id !== null) {
    throw new PrinterRuleError('folder_not_own', 'That printer takes its files from another one');
  }
  const sharer = await trx
    .selectFrom('printers')
    .select('id')
    .where('files_from_printer_id', '=', id)
    .executeTakeFirst();
  if (sharer !== undefined) {
    throw new PrinterRuleError('folder_in_use', 'Other printers take their files from this one');
  }
  await copyFileRecords(trx, id, ownerId);
}

/** What archiving a printer undid around it. */
export interface ArchiveResult {
  /** Ids of the print blocks that were lifted because they were set on the printer. */
  liftedBlocks: string[];
  /** Names of the shared lights that lost the printer as their driver. */
  sharedLightsStopped: string[];
  /** Ids of the printers whose shared folder got a new owner. */
  folderChanged: string[];
}

/** Where a printer stood when it was archived, copied then; the place may be gone since. */
export interface ArchivedFrom {
  placeName: string;
  /** Counted from 0, as the printer's place row. */
  row: number;
  /** Counted from 0, as the printer's place column. */
  column: number;
  locationName: string;
}

/** A printer that was archived, as the archive lists it. */
export interface ArchivedPrinter {
  id: string;
  name: string;
  /** The display name of the printer's model; null without a profile. */
  modelName: string | null;
  /** The printer's own photo, else its model's picture; null for none. */
  imageId: string | null;
  archivedAt: Date;
  /** Where the printer stood; null when it stood nowhere. */
  archivedFrom: ArchivedFrom | null;
}

export interface ArchivedPrinterDetails extends ArchivedPrinter {
  /** What the archive still holds of the printer. */
  counts: { log: number; bedMeasurements: number; configVersions: number };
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
    const id = await namingOrThrow(input.name, () => this.#insert(input));
    const created = await this.get(id);
    if (created === null) throw new Error(`Printer ${id} vanished right after it was created`);
    return created;
  }

  async #insert(input: NewPrinter): Promise<string> {
    return this.#db.transaction().execute(async (trx) => {
      const placement = input.placement ?? null;
      if (placement !== null) await checkPlacement(trx, null, placement);
      const profileId = input.profileId ?? null;
      if (profileId !== null) await lockPrinterProfile(trx, profileId);
      const powerSourceId = input.powerSourceId ?? null;
      if (powerSourceId !== null) {
        await checkPowerSource(trx, powerSourceId, placement?.placeId ?? null);
      }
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
          power_source_id: powerSourceId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // A new printer gets its Manual queue and nothing else (scheduler rethink spec 4.4).
      await trx
        .insertInto('queues')
        .values({
          printer_id: row.id,
          preset: 'manual',
          position: 0,
          colour: PRESET_COLOURS.manual,
        })
        .execute();
      return row.id;
    });
  }

  #select() {
    return this.#db
      .selectFrom('printers')
      .leftJoin('places', 'places.id', 'printers.place_id')
      .innerJoin('locations', (join) =>
        join.on(
          sql<boolean>`locations.id = coalesce(places.location_id, (select id from locations where is_default))`,
        ),
      )
      .leftJoin('power_sources', (join) =>
        join.on(
          sql<boolean>`power_sources.id = coalesce(printers.power_source_id, places.power_source_id, locations.power_source_id)`,
        ),
      )
      .leftJoin('printer_profiles', 'printer_profiles.id', 'printers.profile_id')
      .leftJoin('printer_models', 'printer_models.id', 'printer_profiles.model_id')
      .selectAll('printers')
      .select([
        'places.name as place_name',
        'locations.id as location_id',
        'locations.name as location_name',
        'power_sources.id as effective_source_id',
        'power_sources.name as power_source_name',
        'places.power_source_id as place_source_id',
        'printer_models.image_id as model_image_id',
        'printer_profiles.model_id as model_id',
        sql<ToolRow[] | null>`(select json_agg(printer_tools order by printer_tools.tool)
          from printer_tools where printer_tools.printer_id = printers.id)`.as('tools'),
      ]);
  }

  /** The active printers; archived ones are listed by `listArchived`. */
  async list(): Promise<PrinterRecord[]> {
    const rows = await this.#select()
      .where('printers.archived_at', 'is', null)
      .orderBy('printers.name')
      .execute();
    return rows.map(toRecord);
  }

  async get(id: string): Promise<PrinterRecord | null> {
    const row = await this.#select()
      .where('printers.id', '=', id)
      .where('printers.archived_at', 'is', null)
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  /** Whether the printer is active or archived; null when there is none. */
  async status(id: string): Promise<'active' | 'archived' | null> {
    const row = await this.#db
      .selectFrom('printers')
      .select('archived_at')
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : row.archived_at === null ? 'active' : 'archived';
  }

  /** Names of the shared lights the printer drives, for the archive dialog. */
  async sharedLightsDrivenBy(id: string): Promise<string[]> {
    const rows = await this.#db
      .selectFrom('shared_lights')
      .select('name')
      .where('driving_printer_id', '=', id)
      .orderBy('name')
      .execute();
    return rows.map((row) => row.name);
  }

  /** The active printers of the folder this printer uses, the folder's owner first. */
  async folderPrinters(id: string): Promise<Array<{ id: string; name: string }>> {
    const owner = sql<string>`(select coalesce(files_from_printer_id, id) from printers where id = ${id})`;
    return this.#db
      .selectFrom('printers')
      .select(['id', 'name'])
      .where('archived_at', 'is', null)
      .where((eb) => eb.or([eb('id', '=', owner), eb('files_from_printer_id', '=', owner)]))
      .orderBy(sql`id = ${owner}`, 'desc')
      .orderBy('name')
      .execute();
  }

  /** The name of the printer that gets this printer's folder if it is archived; null for none. */
  async folderHeir(id: string): Promise<string | null> {
    const heir = await this.#sharers(this.#db, id).select('name').executeTakeFirst();
    return heir?.name ?? null;
  }

  /** The printers that take their files from this one, the oldest first. */
  #sharers(db: Kysely<Database>, id: string) {
    return db
      .selectFrom('printers')
      .select('id')
      .where('files_from_printer_id', '=', id)
      .orderBy('created_at')
      .orderBy('id');
  }

  /** The folder outlives its owner: the oldest sharer owns it from now on, with its records. */
  async #passFolderOn(trx: Kysely<Database>, id: string): Promise<string[]> {
    const sharers = await this.#sharers(trx, id).forUpdate().execute();
    const heir = sharers[0]?.id;
    if (heir === undefined) return [];
    await trx
      .updateTable('printers')
      .set({ files_from_printer_id: null })
      .where('id', '=', heir)
      .execute();
    await trx
      .updateTable('printers')
      .set({ files_from_printer_id: heir })
      .where('files_from_printer_id', '=', id)
      .execute();
    await copyFileRecords(trx, id, heir);
    return sharers.map((sharer) => sharer.id);
  }

  /**
   * Archives an active printer in one transaction: it leaves its cell, place, power source and shared
   * folder, its open warnings and spool stretches close, the print blocks set on it are lifted, and it leaves the shared
   * lights it was on, which lose it as their driver. Its records, key and own light descriptors stay.
   * The oldest printer sharing its folder takes the folder over. Where it
   * stood is kept for people, read from the row locked here, so a move that races the archive cannot
   * leave a stale spot. Null when there is no such active printer.
   */
  async archive(id: string, input: { at: Date }): Promise<ArchiveResult | null> {
    const { at } = input;
    return this.#db.transaction().execute(async (trx) => {
      const found = await trx
        .selectFrom('printers')
        .leftJoin('places', 'places.id', 'printers.place_id')
        .leftJoin('locations', 'locations.id', 'places.location_id')
        .select([
          'places.name as place_name',
          'locations.name as location_name',
          'printers.place_row',
          'printers.place_column',
        ])
        .where('printers.id', '=', id)
        .where('printers.archived_at', 'is', null)
        .forUpdate('printers')
        .executeTakeFirst();
      if (found === undefined) return null;
      const from: ArchivedFrom | null =
        found.place_name === null ||
        found.location_name === null ||
        found.place_row === null ||
        found.place_column === null
          ? null
          : {
              placeName: found.place_name,
              row: found.place_row,
              column: found.place_column,
              locationName: found.location_name,
            };
      await trx
        .updateTable('printers')
        .set({
          archived_at: at,
          archived_from: from === null ? null : JSON.stringify(from),
          place_id: null,
          place_row: null,
          place_column: null,
          power_source_id: null,
          files_from_printer_id: null,
        })
        .where('id', '=', id)
        .execute();
      const folderChanged = await this.#passFolderOn(trx, id);
      await trx
        .updateTable('printer_log')
        .set({ cleared_at: at })
        .where('printer_id', '=', id)
        .where('cleared_at', 'is', null)
        .execute();
      await trx
        .updateTable('printer_spool_history')
        .set({ unloaded_at: sql<Date>`greatest(${at}, loaded_at)`, unloaded_by: 'archived' })
        .where('printer_id', '=', id)
        .where('unloaded_at', 'is', null)
        .execute();
      const liftedBlocks = await liftPrinterBlocks(trx, id, at);
      await trx.deleteFrom('shared_light_printers').where('printer_id', '=', id).execute();
      const stopped = await trx
        .updateTable('shared_lights')
        .set({ driving_printer_id: null })
        .where('driving_printer_id', '=', id)
        .returning('name')
        .execute();
      return {
        liftedBlocks,
        sharedLightsStopped: stopped.map((row) => row.name).sort(),
        folderChanged,
      };
    });
  }

  /**
   * Brings an archived printer back, with no place and as one that never connected, under its old
   * name or `input.name`. Null when the printer is not archived. A name an active printer has throws
   * `NameTakenError` and changes nothing.
   */
  async restore(id: string, input: { name?: string }): Promise<PrinterRecord | null> {
    const restored = await this.#db.transaction().execute(async (trx) => {
      const found = await trx
        .selectFrom('printers')
        .select('name')
        .where('id', '=', id)
        .where('archived_at', 'is not', null)
        .forUpdate()
        .executeTakeFirst();
      if (found === undefined) return false;
      const name = input.name ?? found.name;
      await namingOrThrow(name, () =>
        trx
          .updateTable('printers')
          .set({
            archived_at: null,
            archived_from: null,
            ever_connected: false,
            needs_check_reason: null,
            name,
          })
          .where('id', '=', id)
          .execute(),
      );
      return true;
    });
    return restored ? this.get(id) : null;
  }

  #selectArchived() {
    return this.#db
      .selectFrom('printers')
      .leftJoin('printer_profiles', 'printer_profiles.id', 'printers.profile_id')
      .leftJoin('printer_models', 'printer_models.id', 'printer_profiles.model_id')
      .select([
        'printers.id',
        'printers.name',
        'printers.archived_at',
        'printers.archived_from',
        'printers.image_id',
        'printer_models.name as model_name',
        'printer_models.image_id as model_image_id',
      ])
      .where('printers.archived_at', 'is not', null);
  }

  /** The archived printers, the latest archived first. */
  async listArchived(): Promise<ArchivedPrinter[]> {
    const rows = await this.#selectArchived()
      .orderBy('printers.archived_at', 'desc')
      .orderBy('printers.id')
      .execute();
    return rows.map(toArchived);
  }

  /** One archived printer with what the archive holds of it; null when it is unknown or active. */
  async getArchived(id: string): Promise<ArchivedPrinterDetails | null> {
    const row = await this.#selectArchived().where('printers.id', '=', id).executeTakeFirst();
    if (row === undefined) return null;
    const count = async (table: 'printer_log' | 'bed_measurements' | 'config_versions') => {
      const result = await this.#db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('printer_id', '=', id)
        .executeTakeFirstOrThrow();
      return Number(result.n);
    };
    return {
      ...toArchived(row),
      counts: {
        log: await count('printer_log'),
        bedMeasurements: await count('bed_measurements'),
        configVersions: await count('config_versions'),
      },
    };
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
        last_job_file: runtime.lastJobFile,
        last_klippy: runtime.lastKlippy,
        finished_at: runtime.finishedAt,
        paused_at: runtime.pause?.since ?? null,
        pause_cause: runtime.pause?.cause ?? null,
        pause_filename: runtime.pause?.filename ?? null,
        pause_print_duration_s: runtime.pause?.printDurationS ?? null,
        manual_by_user_id: runtime.manualBy?.userId ?? null,
        manual_by_name: runtime.manualBy?.name ?? null,
        manual_via: runtime.manualBy?.via ?? null,
        manual_action: runtime.manualBy?.action ?? null,
        manual_since: runtime.manualBy?.since ?? null,
        manual_reminded: runtime.manualBy?.reminded ?? false,
        last_control_at: runtime.lastControlAt,
        restart_after_print_kind: runtime.restartAfterPrint?.kind ?? null,
        restart_after_print_by_user_id: runtime.restartAfterPrint?.userId ?? null,
        restart_after_print_by_name: runtime.restartAfterPrint?.name ?? null,
        restart_after_print_since: runtime.restartAfterPrint?.since ?? null,
        filament_out: runtime.filamentOut,
        filament_out_tool: runtime.filamentOutTool,
        empty_since: runtime.emptied?.since ?? null,
        empty_by: runtime.emptied?.by ?? null,
        empty_sensor_seen: runtime.emptied?.sensorSeenEmpty ?? false,
        repair_since: runtime.repair?.since ?? null,
        repair_by_user_id: runtime.repair?.userId ?? null,
        repair_by_name: runtime.repair?.name ?? null,
        repair_via: runtime.repair?.via ?? null,
        repair_reasons: runtime.repair?.reasons ?? [],
        repair_note: runtime.repair?.note ?? null,
      })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Refuses a cell that is taken or outside its place with a `PlaceRuleError`, a name another active
   * printer has with a `NameTakenError`, and a folder it may not share with a `PrinterRuleError`. An
   * archived printer is left as it is.
   */
  async update(id: string, changes: PrinterChanges): Promise<void> {
    const apply = () => this.#update(id, changes);
    await (changes.name === undefined ? apply() : namingOrThrow(changes.name, apply));
  }

  async #update(id: string, changes: PrinterChanges): Promise<void> {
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
    if (changes.powerSourceId !== undefined) values.power_source_id = changes.powerSourceId;
    if (changes.filesFromPrinterId !== undefined) {
      values.files_from_printer_id = changes.filesFromPrinterId;
    }
    if (changes.sensorTools !== undefined) {
      values.sensor_tools = JSON.stringify(changes.sensorTools);
    }
    if (Object.keys(values).length === 0) return;
    await this.#db.transaction().execute(async (trx) => {
      if (changes.placement != null) await checkPlacement(trx, id, changes.placement);
      if (changes.filesFromPrinterId != null) {
        await joinFolder(trx, id, changes.filesFromPrinterId);
      }
      if (changes.profileId != null) await lockPrinterProfile(trx, changes.profileId);
      if (changes.powerSourceId !== undefined || changes.placement !== undefined) {
        const current = await trx
          .selectFrom('printers')
          .select(['place_id', 'power_source_id'])
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        const powerSourceId =
          changes.powerSourceId !== undefined ? changes.powerSourceId : current?.power_source_id;
        const placeId =
          changes.placement !== undefined
            ? (changes.placement?.placeId ?? null)
            : (current?.place_id ?? null);
        if (powerSourceId != null) await checkPowerSource(trx, powerSourceId, placeId);
      }
      await trx
        .updateTable('printers')
        .set(values)
        .where('id', '=', id)
        .where('archived_at', 'is', null)
        .execute();
    });
  }

  /** Sets the temperature series the chart leaves out, each once. False for no active printer. */
  async setHiddenTemperatureSeries(id: string, series: readonly string[]): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ hidden_temperature_series: [...new Set(series)] })
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /**
   * Keeps filament without tracking, also as the printer's last list, or ends it with null, which
   * keeps the last list. False for no active printer.
   */
  async setUntracked(id: string, untracked: UntrackedFilament | null): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set(
        untracked === null
          ? { untracked_filament: null }
          : {
              untracked_filament: untrackedJson(untracked),
              untracked_filament_last: JSON.stringify(untracked.entries),
            },
      )
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Keeps what the tools of a printer hold, in place of what was kept before. */
  async setTools(id: string, tools: StoredTool[]): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await trx.deleteFrom('printer_tools').where('printer_id', '=', id).execute();
      if (tools.length === 0) return;
      await trx
        .insertInto('printer_tools')
        .values(
          tools.map((tool) => ({
            printer_id: id,
            tool: tool.tool,
            spool_id: tool.spoolId,
            reported_spool_id: tool.reported,
            untracked: untrackedJson(tool.untracked),
            untracked_last: tool.untrackedLast === null ? null : JSON.stringify(tool.untrackedLast),
            empty_since: tool.empty?.since ?? null,
            empty_by: tool.empty?.by ?? null,
            empty_sensor_seen: tool.empty?.sensorSeenEmpty ?? false,
          })),
        )
        .execute();
    });
  }

  /** Keeps a filament entered by hand, or forgets it with null. False for no active printer. */
  async setManualFilament(id: string, filament: ManualFilament | null): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ manual_filament: filament === null ? null : JSON.stringify(filament) })
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Keeps the Spoolman spool active on the printer, or null for none. False for no active printer. */
  async setSpoolmanSpool(id: string, spoolId: string | null): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ spoolman_spool_id: spoolId })
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Sets the cameras, by name, the printer page leaves out, each once. False for no active printer. */
  async setHiddenCameras(id: string, cameras: readonly string[]): Promise<boolean> {
    const result = await this.#db
      .updateTable('printers')
      .set({ hidden_cameras: [...new Set(cameras)] })
      .where('id', '=', id)
      .where('archived_at', 'is', null)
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
        .where('archived_at', 'is', null)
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
   * Deletes an archived printer for good, with its setting values and the uses its configuration
   * versions and photo hold on stored files; files nothing else uses are purged once the delete has
   * committed. Cascades take the log, bed measurements, versions, backups and its own lights;
   * notifications stay with no printer id and the name they carry. `not_found` when there is no such
   * printer, `not_archived` when it is still on the farm. A printer that an open print block (open at
   * `now`) is set on is refused with a `PrinterRuleError`; lift the block first. With `liftBlocks`
   * (the print blocks feature is off) its blocks are lifted with it instead.
   */
  async deleteArchived(
    id: string,
    now: Date,
    options: { liftBlocks?: boolean } = {},
  ): Promise<'deleted' | 'not_found' | 'not_archived'> {
    const released: string[] = [];
    const outcome = await this.#db.transaction().execute(async (trx) => {
      const found = await trx
        .selectFrom('printers')
        .select('archived_at')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (found === undefined) return 'not_found' as const;
      if (found.archived_at === null) return 'not_archived' as const;
      if (options.liftBlocks === true) {
        await liftOpenBlocks(trx, { kind: 'printer', id }, now);
      } else if (await hasOpenBlock(trx, { kind: 'printer', id }, now)) {
        throw new PrinterRuleError(
          'has_blocks',
          'A print block is still set on this printer; lift it first',
        );
      }
      await trx
        .deleteFrom('setting_values')
        .where((eb) =>
          eb.or([
            eb.and([eb('level', '=', 'printer'), eb('target_id', '=', id)]),
            eb.and([
              eb('level', '=', 'queue'),
              eb(
                'target_id',
                'in',
                eb.selectFrom('queues').select('id').where('printer_id', '=', id),
              ),
            ]),
          ]),
        )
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
      await trx.deleteFrom('printers').where('id', '=', id).execute();
      return 'deleted' as const;
    });
    await this.#files.purge(released);
    return outcome;
  }
}
