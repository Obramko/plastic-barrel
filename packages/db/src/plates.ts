import {
  autoRoleMap,
  copyRoleMap,
  currentVersion,
  type FileRepeat,
  materialKey,
  type Part,
  type Plate,
  type PlateVersion,
  printTimeFromHistory,
  type RoleSlot,
  type SlotFeed,
  unmappedRoles,
  type VersionSlot,
  validateVersion,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import type { Database, PlatesTable } from './database.ts';
import type { ProjectInfo } from './plate-version-projects.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** How many of a version's latest finished prints its print time from history looks at. */
const PRINTS_FOR_TIME = 5;

/**
 * The print times of each version's latest complete runs that skipped no object, newest first, at
 * most five per version (main design 4.2.4, scheduler spec 17.7). Failed and cancelled prints, and
 * prints that left objects out, did not print the whole plate.
 */
async function lastPrinted(
  db: Db,
  versionIds: string[],
): Promise<Array<{ versionId: string; printedS: number }>> {
  const rows = await db
    .selectFrom((eb) =>
      eb
        .selectFrom('print_runs')
        .select([
          'version_id',
          'printed_s',
          sql<number>`row_number() over (partition by version_id order by created_at desc)`.as(
            'place',
          ),
        ])
        .where('version_id', 'in', versionIds)
        .where('outcome', '=', 'complete')
        .where('printed_s', 'is not', null)
        .where(sql<boolean>`coalesce(jsonb_array_length(excluded_objects), 0) = 0`)
        .as('runs'),
    )
    .select(['runs.version_id', 'runs.printed_s'])
    .where('runs.place', '<=', PRINTS_FOR_TIME)
    .orderBy('runs.version_id')
    .orderBy('runs.place')
    .execute();
  return rows.map((row) => ({ versionId: row.version_id ?? '', printedS: row.printed_s ?? 0 }));
}

/**
 * A plate version as the plate page reads it, with the colours its map leaves without a slot and
 * its filament changes at a pause (M2b spec 2.2).
 */
export interface StoredPlateVersion extends PlateVersion {
  historyS: number | null;
  unmapped: Array<{ partId: string; roleId: string }>;
  pauseChanges: Array<{ toSlot: number | null; share: number | null; position?: number | null }>;
  /** When a person or the cleanup of old versions deleted its files; null while it has them. */
  filesDeletedAt: Date | null;
  /**
   * When a person deleted the version (plate current version spec 5). A plate's `versions` never
   * holds a deleted one; only a lookup by id finds it.
   */
  deletedAt: Date | null;
  /**
   * The username of the person who sent the file it was made from (personal slicer addresses); null
   * when the file had no known sender, the account is gone or no upload made it.
   */
  sentByName: string | null;
  /** Whether its file carried a picture, kept as its thumbnail. */
  hasThumbnail: boolean;
  /**
   * The slicer project attached to it: the plate of the project it was sliced from, null when none
   * matched, and whether the farm could read the project; null without one.
   */
  project: { plate: number | null; checked: boolean } | null;
}

export interface PlateWithVersions extends Plate {
  /** Every version that was not deleted, oldest first. */
  versions: StoredPlateVersion[];
  /** When the newest complete print of any of its versions started; null when none finished. */
  lastPrintedAt: Date | null;
  /** Whether it has no version yet because the file of its filled bed was not sent (`fill_beds`). */
  waitsForFile: boolean;
}

export interface NewPlate {
  name: string;
  printerProfileId: string;
  requiredTags: string[];
  /** A service plate yields no parts (plain printing 9.1); fixed for good when the plate is made. */
  service?: boolean;
  /** Whether its code takes the parts off the bed (repeated G-code design 5.3); no when left out. */
  clearsItself?: boolean;
}

export interface NewPlateVersion {
  /** The version's id, when the caller needs it before the version exists (the marker); new otherwise. */
  id?: string;
  yields: Record<string, number>;
  /**
   * The slots; one without a feed is fed by a tool of its own, one without a nozzle temperature has
   * none known.
   */
  slots: Array<
    Omit<VersionSlot, 'feed' | 'nozzleC'> & { feed?: SlotFeed; nozzleC?: number | null }
  >;
  /** The role map; left out, it fills itself or copies the newest version's (spec 2.5). */
  roles?: RoleSlot[];
  durationS?: number | null;
  bedTempC?: number | null;
  pauseChanges?: StoredPlateVersion['pauseChanges'];
  repeat?: FileRepeat | null;
}

function toPlate(row: Selectable<PlatesTable>): Plate {
  return {
    id: row.id,
    name: row.name,
    printerProfileId: row.printer_profile_id,
    requiredTags: row.required_tags,
    archived: row.archived_at !== null,
    chosenVersionId: row.chosen_version_id,
    service: row.service,
    clearsItself: row.clears_itself,
  };
}

/** Reads parts with their roles, by id. */
async function partsById(db: Db, ids: string[]): Promise<Part[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom('parts')
    .leftJoin('part_roles', 'part_roles.part_id', 'parts.id')
    .select([
      'parts.id',
      'parts.name',
      'parts.archived_at',
      'parts.image_id',
      'part_roles.id as role_id',
      'part_roles.name as role_name',
      'part_roles.position',
    ])
    .where('parts.id', 'in', ids)
    .orderBy('part_roles.position')
    .execute();
  const parts = new Map<string, Part>();
  for (const row of rows) {
    const part = parts.get(row.id) ?? {
      id: row.id,
      name: row.name,
      archived: row.archived_at !== null,
      imageId: row.image_id,
      roles: [],
    };
    if (row.role_id !== null && row.role_name !== null && row.position !== null) {
      part.roles.push({ id: row.role_id, name: row.role_name, position: row.position });
    }
    parts.set(row.id, part);
  }
  return [...parts.values()];
}

/**
 * Plates and their immutable versions (M2a spec 2.5). They are made by confirming an upload (M2b
 * spec 2.4), which passes its own transaction to `create` and `addVersion`; the fixtures and the
 * development seed call them too. A version's files are kept by `PlateFileRepository`.
 */
export class PlateRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(options: { archived?: boolean } = {}): Promise<PlateWithVersions[]> {
    let query = this.#db.selectFrom('plates').selectAll();
    if (options.archived === true) query = query.where('archived_at', 'is not', null);
    if (options.archived === false) query = query.where('archived_at', 'is', null);
    const rows = await query.orderBy(sql`lower(name)`).orderBy('id').execute();
    return this.#withVersions(this.#db, rows);
  }

  async get(id: string): Promise<PlateWithVersions | null> {
    return this.#read(this.#db, id);
  }

  /** The names of the plates among `ids`, archived ones too; a deleted plate has no entry. */
  async names(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.#db
      .selectFrom('plates')
      .select(['id', 'name'])
      .where('id', 'in', [...new Set(ids)])
      .execute();
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /**
   * How many plates in use print with each of these filament profiles, by profile id: active plates
   * the scheduler may pick, by the version new work prints. A profile no such plate needs is absent.
   */
  async usingProfiles(profileIds: readonly string[]): Promise<Map<string, number>> {
    if (profileIds.length === 0) return new Map();
    const rows = await this.#db
      .selectFrom('plates')
      .selectAll()
      .where('archived_at', 'is', null)
      .where('service', '=', false)
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('plate_versions')
          .innerJoin('plate_version_slots', 'plate_version_slots.version_id', 'plate_versions.id')
          .select('plate_versions.plate_id')
          .where('plate_version_slots.filament_profile_id', 'in', [...profileIds]),
      )
      .execute();
    const asked = new Set(profileIds);
    const counts = new Map<string, number>();
    for (const plate of await this.#withVersions(this.#db, rows)) {
      const slots = currentVersion(plate, plate.versions)?.slots ?? [];
      for (const id of new Set(slots.map((slot) => slot.filamentProfileId))) {
        if (asked.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }

  /** Refuses a printer profile that does not exist with `unknown_printer_profile`. */
  async create(input: NewPlate, within?: Transaction<Database>): Promise<PlateWithVersions> {
    return this.#transaction(within, async (trx) => {
      await this.#checkPrinterProfile(trx, input.printerProfileId);
      const row = await trx
        .insertInto('plates')
        .values({
          name: input.name,
          printer_profile_id: input.printerProfileId,
          required_tags: input.requiredTags,
          service: input.service ?? false,
          clears_itself: input.clearsItself ?? false,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return this.#readOrThrow(trx, row.id);
    });
  }

  async update(
    id: string,
    changes: Partial<{
      name: string;
      requiredTags: string[];
      archived: boolean;
      clearsItself: boolean;
    }>,
    within?: Transaction<Database>,
  ): Promise<PlateWithVersions> {
    return this.#transaction(within, async (trx) => {
      await this.#lock(trx, id);
      const values: Record<string, unknown> = {};
      if (changes.name !== undefined) values.name = changes.name;
      if (changes.requiredTags !== undefined) values.required_tags = changes.requiredTags;
      if (changes.clearsItself !== undefined) values.clears_itself = changes.clearsItself;
      if (changes.archived !== undefined) {
        values.archived_at = changes.archived ? sql`coalesce(archived_at, now())` : null;
      }
      if (Object.keys(values).length > 0) {
        await trx.updateTable('plates').set(values).where('id', '=', id).execute();
      }
      return this.#readOrThrow(trx, id);
    });
  }

  /** Deletes a plate without versions; one with versions is refused with `in_use`. */
  async delete(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const plate = await this.#lock(trx, id);
      const version = await trx
        .selectFrom('plate_versions')
        .select('id')
        .where('plate_id', '=', id)
        .executeTakeFirst();
      if (version !== undefined) {
        throw new CatalogRuleError('in_use', `${plate.name} has versions; archive it instead`);
      }
      // The projects of its filled beds: the hourly cleanup deletes the files nothing else uses.
      await trx
        .deleteFrom('file_usage')
        .where('consumer', '=', 'fill_bed')
        .where('ref_id', 'in', (eb) =>
          eb
            .selectFrom('fill_beds')
            .select(sql<string>`fill_beds.id::text`.as('ref_id'))
            .where('plate_id', '=', id),
        )
        .execute();
      await trx.deleteFrom('plates').where('id', '=', id).execute();
    });
  }

  /**
   * Moves the plate to another printer profile (spec 2.5): each filament profile its slots use is
   * replaced by the one of the same name under the new printer profile, created with the old
   * profile's material and no links when missing. One of that name with another material refuses
   * the whole change with `material_mismatch`. The tags stay; the same printer profile changes
   * nothing.
   */
  async changePrinterProfile(id: string, printerProfileId: string): Promise<PlateWithVersions> {
    return this.#db.transaction().execute(async (trx) => {
      const plate = await this.#lock(trx, id);
      if (plate.printer_profile_id === printerProfileId) return this.#readOrThrow(trx, id);
      await this.#checkPrinterProfile(trx, printerProfileId);
      const used = await trx
        .selectFrom('plate_version_slots')
        .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_slots.version_id')
        .innerJoin(
          'filament_profiles',
          'filament_profiles.id',
          'plate_version_slots.filament_profile_id',
        )
        .select(['filament_profiles.id', 'filament_profiles.name', 'filament_profiles.material'])
        .where('plate_versions.plate_id', '=', id)
        .distinct()
        .execute();
      for (const profile of used) {
        await trx
          .insertInto('filament_profiles')
          .values({
            name: profile.name,
            printer_profile_id: printerProfileId,
            material: profile.material,
          })
          .onConflict((oc) => oc.columns(['name', 'printer_profile_id']).doNothing())
          .execute();
        const target = await trx
          .selectFrom('filament_profiles')
          .select(['id', 'material'])
          .where('name', '=', profile.name)
          .where('printer_profile_id', '=', printerProfileId)
          .executeTakeFirstOrThrow();
        if (materialKey(target.material) !== materialKey(profile.material)) {
          throw new CatalogRuleError(
            'material_mismatch',
            `${profile.name} is a ${target.material} profile on the new printer profile, not ${profile.material}`,
          );
        }
        await trx
          .updateTable('plate_version_slots')
          .set({ filament_profile_id: target.id })
          .where('filament_profile_id', '=', profile.id)
          .where('version_id', 'in', (eb) =>
            eb.selectFrom('plate_versions').select('id').where('plate_id', '=', id),
          )
          .execute();
      }
      await trx
        .updateTable('plates')
        .set({ printer_profile_id: printerProfileId })
        .where('id', '=', id)
        .execute();
      return this.#readOrThrow(trx, id);
    });
  }

  /**
   * Adds the next version. Without `roles` the map fills itself (one slot, one role per part) or
   * copies the current version's, else the newest one's; a version `validateVersion` refuses throws
   * its problem as a `CatalogRuleError`. Its number counts deleted versions too, so none repeats. A
   * version with a print time and a bed temperature becomes current: the plate forgets the version a
   * person chose (plate current version spec 4.2).
   */
  async addVersion(
    plateId: string,
    input: NewPlateVersion,
    within?: Transaction<Database>,
  ): Promise<StoredPlateVersion> {
    return this.#transaction(within, async (trx) => {
      const plate = await this.#lock(trx, plateId);
      const slots: VersionSlot[] = input.slots.map((slot) => ({
        ...slot,
        feed: slot.feed ?? 'tool',
        nozzleC: slot.nozzleC == null ? null : Math.round(slot.nozzleC),
      }));
      const parts = await partsById(trx, Object.keys(input.yields));
      if (parts.length !== Object.keys(input.yields).length) {
        throw new CatalogRuleError('unknown_part', 'A yielded part does not exist');
      }
      const read = await this.#readOrThrow(trx, plateId);
      const basis = currentVersion(read, read.versions) ?? read.versions.at(-1);
      const roles =
        input.roles ??
        autoRoleMap(slots, parts) ??
        (basis === undefined ? null : copyRoleMap(basis, slots, parts)) ??
        [];
      const profileIds = slots.map((slot) => slot.filamentProfileId);
      const profiles =
        profileIds.length === 0
          ? []
          : await trx
              .selectFrom('filament_profiles')
              .select(['id', 'printer_profile_id as printerProfileId'])
              .where('id', 'in', profileIds)
              .execute();
      const problem = validateVersion(
        { yields: input.yields, slots, roles },
        parts,
        profiles,
        plate.printer_profile_id,
        plate.service,
      );
      if (problem !== 'ok') {
        throw new CatalogRuleError(problem, `The version cannot be stored: ${problem}`);
      }
      const { last } = await trx
        .selectFrom('plate_versions')
        .select((eb) => eb.fn.max('number').as('last'))
        .where('plate_id', '=', plateId)
        .executeTakeFirstOrThrow();
      if (input.durationS != null && input.bedTempC != null) {
        await trx
          .updateTable('plates')
          .set({ chosen_version_id: null })
          .where('id', '=', plateId)
          .execute();
      }
      const row = await trx
        .insertInto('plate_versions')
        .values({
          ...(input.id === undefined ? {} : { id: input.id }),
          plate_id: plateId,
          number: (last ?? 0) + 1,
          duration_s: input.durationS ?? null,
          bed_temp_c: input.bedTempC ?? null,
          pause_changes: JSON.stringify(input.pauseChanges ?? []),
          repeat: input.repeat == null ? null : JSON.stringify(input.repeat),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // A service plate's version yields nothing, and an empty insert is no statement.
      if (Object.keys(input.yields).length > 0) {
        await trx
          .insertInto('plate_version_parts')
          .values(
            Object.entries(input.yields).map(([partId, count]) => ({
              version_id: row.id,
              part_id: partId,
              count,
            })),
          )
          .execute();
      }
      if (slots.length > 0) {
        await trx
          .insertInto('plate_version_slots')
          .values(
            slots.map((slot) => ({
              version_id: row.id,
              slot: slot.slot,
              filament_profile_id: slot.filamentProfileId,
              grams: slot.grams,
              feed: slot.feed,
              nozzle_c: slot.nozzleC,
              slicer_density: slot.slicerDensity ?? null,
            })),
          )
          .execute();
      }
      if (roles.length > 0) {
        await trx
          .insertInto('plate_version_roles')
          .values(
            roles.map((entry) => ({
              version_id: row.id,
              part_id: entry.partId,
              role_id: entry.roleId,
              slot: entry.slot,
            })),
          )
          .execute();
      }
      const stored = (await this.#readOrThrow(trx, plateId)).versions.find((v) => v.id === row.id);
      if (stored === undefined) throw new Error('The new version is missing');
      return stored;
    });
  }

  /**
   * One version by its id, with its plate's id; null when there is none. Read in the caller's
   * transaction when it passes one.
   */
  async version(
    versionId: string,
    within?: Transaction<Database>,
  ): Promise<(StoredPlateVersion & { plateId: string }) | null> {
    const db = within ?? this.#db;
    const row = await db
      .selectFrom('plates')
      .innerJoin('plate_versions', 'plate_versions.plate_id', 'plates.id')
      .selectAll('plates')
      .where('plate_versions.id', '=', versionId)
      .executeTakeFirst();
    if (row === undefined) return null;
    const [plate] = await this.#withVersions(db, [row], true);
    const version = plate?.versions.find((v) => v.id === versionId);
    return version === undefined ? null : { ...version, plateId: row.id };
  }

  /** The number each plate's next version gets, deleted versions counted; plates with none are left out. */
  async nextNumbers(): Promise<Map<string, number>> {
    const rows = await this.#db
      .selectFrom('plate_versions')
      .select(['plate_id', (eb) => eb.fn.max('number').as('last')])
      .groupBy('plate_id')
      .execute();
    return new Map(rows.map((row) => [row.plate_id, row.last + 1]));
  }

  /**
   * Marks one of the plate's versions as current (plate current version spec 4.3). A version of
   * another plate or a deleted one is refused with `not_found`; whether it can print is the caller's
   * check.
   */
  async choose(plateId: string, versionId: string): Promise<PlateWithVersions> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, plateId);
      const found = await trx
        .selectFrom('plate_versions')
        .select('id')
        .where('id', '=', versionId)
        .where('plate_id', '=', plateId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (found === undefined) throw new CatalogRuleError('not_found', 'No such version');
      await trx
        .updateTable('plates')
        .set({ chosen_version_id: versionId })
        .where('id', '=', plateId)
        .execute();
      return this.#readOrThrow(trx, plateId);
    });
  }

  /**
   * Marks a version deleted (plate current version spec 5): it leaves its plate's versions, and the
   * plate forgets it as its chosen version. Its files are the caller's to delete first.
   */
  async markDeleted(versionId: string, at: Date): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('plate_versions')
        .select('plate_id')
        .where('id', '=', versionId)
        .executeTakeFirst();
      if (row === undefined) return;
      await this.#lock(trx, row.plate_id);
      await trx
        .updateTable('plate_versions')
        .set({ deleted_at: at })
        .where('id', '=', versionId)
        .where('deleted_at', 'is', null)
        .execute();
      await trx
        .updateTable('plates')
        .set({ chosen_version_id: null })
        .where('id', '=', row.plate_id)
        .where('chosen_version_id', '=', versionId)
        .execute();
    });
  }

  /** Runs `work` in the caller's transaction, or in one of its own. */
  #transaction<T>(
    within: Transaction<Database> | undefined,
    work: (trx: Transaction<Database>) => Promise<T>,
  ): Promise<T> {
    return within === undefined ? this.#db.transaction().execute(work) : work(within);
  }

  async #checkPrinterProfile(trx: Transaction<Database>, id: string): Promise<void> {
    const profile = await trx
      .selectFrom('printer_profiles')
      .select('id')
      .where('id', '=', id)
      .forShare()
      .executeTakeFirst();
    if (profile === undefined) {
      throw new CatalogRuleError('unknown_printer_profile', 'No such printer profile');
    }
  }

  async #lock(trx: Transaction<Database>, id: string): Promise<Selectable<PlatesTable>> {
    const plate = await trx
      .selectFrom('plates')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (plate === undefined) throw new CatalogRuleError('not_found', 'No such plate');
    return plate;
  }

  async #readOrThrow(db: Db, id: string): Promise<PlateWithVersions> {
    const plate = await this.#read(db, id);
    if (plate === null) throw new CatalogRuleError('not_found', 'No such plate');
    return plate;
  }

  async #read(db: Db, id: string): Promise<PlateWithVersions | null> {
    const row = await db.selectFrom('plates').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return null;
    const [plate] = await this.#withVersions(db, [row]);
    return plate ?? null;
  }

  /**
   * The plates with their versions, in as many queries for many plates as for one. Deleted versions
   * are left out unless `withDeleted`, which only a lookup by id asks for.
   */
  async #withVersions(
    db: Db,
    plates: Selectable<PlatesTable>[],
    withDeleted = false,
  ): Promise<PlateWithVersions[]> {
    if (plates.length === 0) return [];
    let query = db
      .selectFrom('plate_versions')
      .selectAll()
      .where(
        'plate_id',
        'in',
        plates.map((plate) => plate.id),
      );
    if (!withDeleted) query = query.where('deleted_at', 'is', null);
    const versionRows = await query.orderBy('number').execute();
    const waiting = new Set(
      (
        await db
          .selectFrom('fill_beds')
          .select('plate_id')
          .where('sent_at', 'is', null)
          .where(
            'plate_id',
            'in',
            plates.map((plate) => plate.id),
          )
          .execute()
      ).map((row) => row.plate_id),
    );
    const ids = versionRows.map((version) => version.id);
    const [yields, slots, roles, files, printed, senders, projects] =
      ids.length === 0
        ? [[], [], [], [], [], [], []]
        : await Promise.all([
            db
              .selectFrom('plate_version_parts')
              .selectAll()
              .where('version_id', 'in', ids)
              .execute(),
            db
              .selectFrom('plate_version_slots')
              .selectAll()
              .where('version_id', 'in', ids)
              .orderBy('slot')
              .execute(),
            db
              .selectFrom('plate_version_roles')
              .selectAll()
              .where('version_id', 'in', ids)
              .execute(),
            db
              .selectFrom('plate_version_files')
              .select(['version_id as ref_id', 'role'])
              .where('role', 'in', ['marked', 'thumbnail'])
              .where('version_id', 'in', ids)
              .execute(),
            lastPrinted(db, ids),
            // The first upload with a known sender that became each version.
            db
              .selectFrom('plate_uploads')
              .innerJoin('users', 'users.id', 'plate_uploads.sent_by')
              .distinctOn('plate_uploads.version_id')
              .select(['plate_uploads.version_id', 'users.username'])
              .where('plate_uploads.version_id', 'in', ids)
              .orderBy('plate_uploads.version_id')
              .orderBy('plate_uploads.created_at')
              .execute(),
            db
              .selectFrom('plate_version_projects')
              .select(['version_id', 'plate_index', 'slicer'])
              .where('version_id', 'in', ids)
              .execute(),
          ]);
    const lastRuns =
      ids.length === 0
        ? []
        : await db
            .selectFrom('print_runs')
            .select(['version_id', (eb) => eb.fn.max('created_at').as('at')])
            .where('version_id', 'in', ids)
            .where('outcome', '=', 'complete')
            .groupBy('version_id')
            .execute();
    const parts = await partsById(db, [...new Set(yields.map((entry) => entry.part_id))]);
    const withFile = new Set(
      files.filter((file) => file.role === 'marked').map((file) => file.ref_id),
    );
    const withThumbnail = new Set(
      files.filter((file) => file.role === 'thumbnail').map((file) => file.ref_id),
    );
    const plateOfVersion = new Map(versionRows.map((version) => [version.id, version.plate_id]));
    const printedAt = new Map<string, Date>();
    for (const run of lastRuns) {
      const plateId = plateOfVersion.get(run.version_id ?? '');
      const at = run.at === null ? null : new Date(run.at);
      if (plateId === undefined || at === null) continue;
      const known = printedAt.get(plateId);
      if (known === undefined || at > known) printedAt.set(plateId, at);
    }
    const senderOf = new Map(senders.map((row) => [row.version_id, row.username]));
    const projectOf = new Map(
      projects.map((row) => [
        row.version_id,
        { plate: row.plate_index, checked: (row.slicer as ProjectInfo['slicer']).checked },
      ]),
    );
    const yieldsOf = Map.groupBy(yields, (entry) => entry.version_id);
    const slotsOf = Map.groupBy(slots, (slot) => slot.version_id);
    const rolesOf = Map.groupBy(roles, (entry) => entry.version_id);
    const printedOf = Map.groupBy(printed, (run) => run.versionId);
    const versions = versionRows.map((version): [string, StoredPlateVersion] => {
      const stored: PlateVersion = {
        id: version.id,
        number: version.number,
        createdAt: version.created_at,
        durationS: version.duration_s,
        historyS: printTimeFromHistory(
          (printedOf.get(version.id) ?? []).map((run) => run.printedS).reverse(),
        ),
        bedTempC: version.bed_temp_c,
        yields: Object.fromEntries(
          (yieldsOf.get(version.id) ?? []).map((entry) => [entry.part_id, entry.count]),
        ),
        slots: (slotsOf.get(version.id) ?? []).map((slot) => ({
          slot: slot.slot,
          filamentProfileId: slot.filament_profile_id,
          grams: Number(slot.grams),
          feed: slot.feed as SlotFeed,
          nozzleC: slot.nozzle_c,
          ...(slot.slicer_density === null ? {} : { slicerDensity: slot.slicer_density }),
        })),
        roles: (rolesOf.get(version.id) ?? []).map((entry) => ({
          partId: entry.part_id,
          roleId: entry.role_id,
          slot: entry.slot,
        })),
        repeat: version.repeat as FileRepeat | null,
        hasFile: withFile.has(version.id),
      };
      return [
        version.plate_id,
        {
          ...stored,
          historyS: stored.historyS ?? null,
          unmapped: unmappedRoles(stored, parts),
          pauseChanges: version.pause_changes as StoredPlateVersion['pauseChanges'],
          filesDeletedAt: version.files_deleted_at,
          deletedAt: version.deleted_at,
          sentByName: senderOf.get(version.id) ?? null,
          hasThumbnail: withThumbnail.has(version.id),
          project: projectOf.get(version.id) ?? null,
        },
      ];
    });
    const versionsOf = Map.groupBy(versions, ([plateId]) => plateId);
    return plates.map((plate) => ({
      ...toPlate(plate),
      versions: (versionsOf.get(plate.id) ?? []).map(([, version]) => version),
      lastPrintedAt: printedAt.get(plate.id) ?? null,
      waitsForFile: waiting.has(plate.id) && !versionsOf.has(plate.id),
    }));
  }
}
