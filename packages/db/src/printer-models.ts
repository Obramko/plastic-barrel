import type {
  BedGeometry,
  BedPoint,
  CatalogRef,
  PrinterTechnology,
  ProfileMode,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, PrinterModelsTable, PrinterProfilesTable } from './database.ts';
import type { FileStore } from './files/index.ts';
import { fillOverrides } from './settings.ts';

/** Where an imported model or profile came from (ADR 0012). */
export interface CatalogOrigin {
  /** The source's id, such as `orca`. */
  id: string;
  /** Stable within the source. */
  key: string;
  ref: CatalogRef;
}

/** A kind of printer (spec 3.2a). */
export interface PrinterModelRecord {
  id: string;
  vendor: string;
  name: string;
  technology: PrinterTechnology;
  variants: string[];
  bed: BedGeometry;
  imageId: string | null;
  source: CatalogOrigin | null;
  /** How many printers have a profile of this model. */
  printerCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** One way a model is set up (spec 3.2b). */
export interface PrinterProfileRecord {
  id: string;
  modelId: string;
  name: string;
  variant: string | null;
  nozzleDiameters: number[];
  nozzleType: string | null;
  gcodeFlavor: string | null;
  /** The profile's own bed, or null when it uses its model's. */
  bed: BedGeometry | null;
  /** Single unless the profile is one of an IDEX printer's copy or mirror modes (IDEX spec 3.2). */
  mode: ProfileMode;
  source: CatalogOrigin | null;
  /** How many printers have this profile. */
  printerCount: number;
  createdAt: Date;
}

export interface NewPrinterModel {
  vendor: string;
  name: string;
  technology?: PrinterTechnology;
  variants?: string[];
  bed: BedGeometry;
}

export type PrinterModelChanges = Partial<NewPrinterModel>;

export interface NewPrinterProfile {
  modelId: string;
  name: string;
  variant?: string | null;
  nozzleDiameters?: number[];
  nozzleType?: string | null;
  gcodeFlavor?: string | null;
  /** Null or left out: the model's bed. */
  bed?: BedGeometry | null;
  /** Left out: single. */
  mode?: ProfileMode;
}

export type PrinterProfileChanges = Partial<Omit<NewPrinterProfile, 'modelId'>>;

/** A model with its profiles as a catalog source describes them, to be stored or updated. */
export interface ImportedModel {
  model: NewPrinterModel & { source: CatalogOrigin };
  profiles: Array<
    Omit<NewPrinterProfile, 'modelId'> & {
      source: CatalogOrigin;
      /**
       * The thumbnails the source's preset asks for, in Orca's form. They become the profile's
       * `serviceThumbnails` value only when the profile has none: a value found there is kept,
       * because an earlier import's cannot be told from a person's.
       */
      serviceThumbnails?: string | null;
    }
  >;
  /** The model's picture; left out keeps the picture it has. */
  imageId?: string | null;
}

export interface ImportResult {
  modelId: string;
  created: boolean;
  profiles: Array<{ id: string; key: string; created: boolean }>;
}

export type ModelRuleCode =
  | 'unknown_model'
  | 'unknown_profile'
  | 'model_in_use'
  | 'profile_in_use'
  | 'invalid_replacement'
  | 'profile_has_plates'
  | 'mode_profile';

/** A change refused because of what uses or is missing; `printers` names the printers in the way. */
export class ModelRuleError extends Error {
  readonly code: ModelRuleCode;
  readonly printers: string[];

  constructor(code: ModelRuleCode, message: string, printers: string[] = []) {
    super(message);
    this.name = 'ModelRuleError';
    this.code = code;
    this.printers = printers;
  }
}

function points(value: unknown): BedPoint[] {
  return Array.isArray(value) ? (value as BedPoint[]) : [];
}

function origin(row: {
  source: string | null;
  source_key: string | null;
  source_ref: unknown;
}): CatalogOrigin | null {
  return row.source === null || row.source_key === null
    ? null
    : { id: row.source, key: row.source_key, ref: (row.source_ref ?? {}) as CatalogRef };
}

type ModelRow = Selectable<PrinterModelsTable> & { printer_count: number };
type ProfileRow = Selectable<PrinterProfilesTable> & { printer_count: number };

function toModel(row: ModelRow): PrinterModelRecord {
  return {
    id: row.id,
    vendor: row.vendor,
    name: row.name,
    technology: row.technology as PrinterTechnology,
    variants: row.variants,
    bed: {
      polygon: points(row.bed_polygon),
      exclude: points(row.bed_exclude),
      maxHeight: row.max_height,
    },
    imageId: row.image_id,
    source: origin(row),
    printerCount: row.printer_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toProfile(row: ProfileRow): PrinterProfileRecord {
  return {
    id: row.id,
    modelId: row.model_id,
    name: row.name,
    variant: row.variant,
    nozzleDiameters: row.nozzle_diameters,
    nozzleType: row.nozzle_type,
    gcodeFlavor: row.gcode_flavor,
    bed:
      row.bed_polygon === null || row.max_height === null
        ? null
        : {
            polygon: points(row.bed_polygon),
            exclude: points(row.bed_exclude),
            maxHeight: row.max_height,
          },
    mode: row.mode,
    source: origin(row),
    printerCount: row.printer_count,
    createdAt: row.created_at,
  };
}

function modelValues(input: PrinterModelChanges): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (input.vendor !== undefined) values.vendor = input.vendor;
  if (input.name !== undefined) values.name = input.name;
  if (input.technology !== undefined) values.technology = input.technology;
  if (input.variants !== undefined) values.variants = input.variants;
  if (input.bed !== undefined) {
    values.bed_polygon = JSON.stringify(input.bed.polygon);
    values.bed_exclude = JSON.stringify(input.bed.exclude);
    values.max_height = input.bed.maxHeight;
  }
  return values;
}

function profileValues(input: PrinterProfileChanges): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (input.name !== undefined) values.name = input.name;
  if (input.variant !== undefined) values.variant = input.variant;
  if (input.nozzleDiameters !== undefined) values.nozzle_diameters = input.nozzleDiameters;
  if (input.nozzleType !== undefined) values.nozzle_type = input.nozzleType;
  if (input.gcodeFlavor !== undefined) values.gcode_flavor = input.gcodeFlavor;
  if (input.mode !== undefined) values.mode = input.mode;
  if (input.bed !== undefined) {
    values.bed_polygon = input.bed === null ? null : JSON.stringify(input.bed.polygon);
    values.bed_exclude = input.bed === null ? null : JSON.stringify(input.bed.exclude);
    values.max_height = input.bed?.maxHeight ?? null;
  }
  return values;
}

function sourceValues(source: CatalogOrigin): Record<string, unknown> {
  return { source: source.id, source_key: source.key, source_ref: JSON.stringify(source.ref) };
}

/** Printer models and their profiles (spec 3.2a, 3.2b). */
export class PrinterModelRepository {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#files = files;
  }

  #models(db: Kysely<Database> = this.#db) {
    return db
      .selectFrom('printer_models')
      .selectAll('printer_models')
      .select(
        sql<number>`(select count(*)::int from printers join printer_profiles on printer_profiles.id = printers.profile_id where printer_profiles.model_id = printer_models.id)`.as(
          'printer_count',
        ),
      );
  }

  #profiles(db: Kysely<Database> = this.#db) {
    return db
      .selectFrom('printer_profiles')
      .selectAll('printer_profiles')
      .select(
        sql<number>`(select count(*)::int from printers where printers.profile_id = printer_profiles.id)`.as(
          'printer_count',
        ),
      );
  }

  /** By vendor, then name. */
  async listModels(): Promise<PrinterModelRecord[]> {
    const rows = await this.#models().orderBy('vendor').orderBy('name').orderBy('id').execute();
    return rows.map(toModel);
  }

  async getModel(id: string): Promise<PrinterModelRecord | null> {
    const row = await this.#models().where('id', '=', id).executeTakeFirst();
    return row === undefined ? null : toModel(row);
  }

  async createModel(input: NewPrinterModel): Promise<PrinterModelRecord> {
    const row = await this.#db
      .insertInto('printer_models')
      .values(modelValues(input) as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    return this.#mustGetModel(row.id);
  }

  /** Returns false when there is no such model. */
  async updateModel(id: string, changes: PrinterModelChanges, now: Date): Promise<boolean> {
    const values = modelValues(changes);
    const result = await this.#db
      .updateTable('printer_models')
      .set({ ...values, updated_at: now })
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /**
   * Sets the model's picture to the stored file `sha256`, or removes it with null; the picture it had
   * is released and purged unless something else shows it. Returns false when there is no such model.
   */
  async setModelImage(id: string, sha256: string | null, now: Date): Promise<boolean> {
    const released: string[] = [];
    const found = await this.#db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable('printer_models')
        .set({ image_id: sha256, updated_at: now })
        .where('id', '=', id)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) return false;
      released.push(...(await this.#holdPicture(trx, id, sha256)));
      return true;
    });
    await this.#files.purge(released);
    return found;
  }

  /** Makes the model's `photo` use the file `sha256` (none for null) and returns what it released. */
  async #holdPicture(
    trx: Transaction<Database>,
    modelId: string,
    sha256: string | null,
  ): Promise<string[]> {
    const released = await this.#files.detach(trx, {
      consumer: 'printer_model',
      refId: modelId,
      role: 'photo',
    });
    if (sha256 !== null) {
      await this.#files.attach(trx, {
        sha256,
        consumer: 'printer_model',
        refId: modelId,
        role: 'photo',
      });
    }
    return released;
  }

  /**
   * Deletes the model with its profiles, setting values and picture use; a picture nothing else
   * shows is purged once the delete has committed. Refused with `model_in_use` while a printer has
   * one of its profiles; returns false when there is no such model.
   */
  async deleteModel(id: string): Promise<boolean> {
    const released: string[] = [];
    const deleted = await this.#db.transaction().execute(async (trx) => {
      const users = await trx
        .selectFrom('printers')
        .innerJoin('printer_profiles', 'printer_profiles.id', 'printers.profile_id')
        .select('printers.name')
        .where('printer_profiles.model_id', '=', id)
        .orderBy('printers.name')
        .execute();
      if (users.length > 0) {
        const names = users.map((user) => user.name);
        throw new ModelRuleError(
          'model_in_use',
          `Printers use this model: ${names.join(', ')}`,
          names,
        );
      }
      const plates = await trx
        .selectFrom('plates')
        .innerJoin('printer_profiles', 'printer_profiles.id', 'plates.printer_profile_id')
        .select('plates.name')
        .where('printer_profiles.model_id', '=', id)
        .orderBy('plates.name')
        .execute();
      if (plates.length > 0) {
        throw new ModelRuleError(
          'model_in_use',
          `Plates were sliced for this model: ${plates.map((plate) => plate.name).join(', ')}`,
        );
      }
      await trx
        .deleteFrom('setting_values')
        .where('level', '=', 'model')
        .where('target_id', '=', id)
        .execute();
      await trx
        .deleteFrom('setting_values')
        .where('level', '=', 'profile')
        .where(
          'target_id',
          'in',
          trx.selectFrom('printer_profiles').select('id').where('model_id', '=', id),
        )
        .execute();
      released.push(
        ...(await this.#files.detach(trx, { consumer: 'printer_model', refId: id, role: 'photo' })),
      );
      const result = await trx.deleteFrom('printer_models').where('id', '=', id).executeTakeFirst();
      return result.numDeletedRows > 0n;
    });
    await this.#files.purge(released);
    return deleted;
  }

  /** By model, then name. */
  async listProfiles(): Promise<PrinterProfileRecord[]> {
    const rows = await this.#profiles().orderBy('model_id').orderBy('name').orderBy('id').execute();
    return rows.map(toProfile);
  }

  async getProfile(id: string): Promise<PrinterProfileRecord | null> {
    const row = await this.#profiles().where('id', '=', id).executeTakeFirst();
    return row === undefined ? null : toProfile(row);
  }

  /** Refused with `unknown_model` when the model does not exist. */
  async createProfile(input: NewPrinterProfile): Promise<PrinterProfileRecord> {
    const id = await this.#db.transaction().execute(async (trx) => {
      await lockModel(trx, input.modelId);
      const row = await trx
        .insertInto('printer_profiles')
        .values({ ...profileValues(input), model_id: input.modelId } as never)
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });
    return this.#mustGetProfile(id);
  }

  /**
   * Returns false when there is no such profile. A new mode is refused with `profile_has_plates`
   * while plates were sliced for the profile, since they were sliced for its mode (IDEX spec 3.6),
   * and with `mode_profile` while a printer has the profile (3.3).
   */
  async updateProfile(id: string, changes: PrinterProfileChanges): Promise<boolean> {
    const values = profileValues(changes);
    if (Object.keys(values).length === 0) return (await this.getProfile(id)) !== null;
    return this.#db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('printer_profiles')
        .select('mode')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) return false;
      if (changes.mode !== undefined && changes.mode !== current.mode) {
        const plate = await trx
          .selectFrom('plates')
          .select('id')
          .where('printer_profile_id', '=', id)
          .executeTakeFirst();
        if (plate !== undefined) {
          throw new ModelRuleError(
            'profile_has_plates',
            'Plates were sliced for this profile in its mode',
          );
        }
        if (changes.mode !== 'single') {
          const users = await trx
            .selectFrom('printers')
            .select('name')
            .where('profile_id', '=', id)
            .orderBy('name')
            .execute();
          if (users.length > 0) {
            const names = users.map((user) => user.name);
            throw new ModelRuleError(
              'mode_profile',
              `Printers use this profile: ${names.join(', ')}`,
              names,
            );
          }
        }
      }
      await trx.updateTable('printer_profiles').set(values).where('id', '=', id).execute();
      return true;
    });
  }

  /**
   * Deletes a profile; returns false when there is no such profile. Printers that use it move to
   * `replacementId`, another profile of the same model, in the same transaction. Without one it is
   * refused with `profile_in_use` while a printer has it; a replacement that does not exist is
   * refused with `unknown_profile`, one of another model or the profile itself with
   * `invalid_replacement`.
   */
  async deleteProfile(id: string, options: { replacementId?: string } = {}): Promise<boolean> {
    return this.#db.transaction().execute(async (trx) => {
      // Locked so that no printer gets the profile while it is being deleted.
      const profile = await trx
        .selectFrom('printer_profiles')
        .select('model_id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (profile === undefined) return false;
      const { replacementId } = options;
      if (replacementId !== undefined) {
        await lockPrinterProfile(trx, replacementId);
        const replacement = await trx
          .selectFrom('printer_profiles')
          .select('model_id')
          .where('id', '=', replacementId)
          .executeTakeFirstOrThrow();
        if (replacementId === id || replacement.model_id !== profile.model_id) {
          throw new ModelRuleError(
            'invalid_replacement',
            'The replacement must be another profile of the same model',
          );
        }
        await trx
          .updateTable('printers')
          .set({ profile_id: replacementId })
          .where('profile_id', '=', id)
          .execute();
      }
      const users = await trx
        .selectFrom('printers')
        .select('name')
        .where('profile_id', '=', id)
        .orderBy('name')
        .execute();
      if (users.length > 0) {
        const names = users.map((user) => user.name);
        throw new ModelRuleError(
          'profile_in_use',
          `Printers use this profile: ${names.join(', ')}`,
          names,
        );
      }
      const plates = await trx
        .selectFrom('plates')
        .select('name')
        .where('printer_profile_id', '=', id)
        .orderBy('name')
        .execute();
      if (plates.length > 0) {
        throw new ModelRuleError(
          'profile_in_use',
          `Plates were sliced for this profile: ${plates.map((plate) => plate.name).join(', ')}`,
        );
      }
      await trx
        .deleteFrom('setting_values')
        .where('level', '=', 'profile')
        .where('target_id', '=', id)
        .execute();
      const result = await trx
        .deleteFrom('printer_profiles')
        .where('id', '=', id)
        .executeTakeFirst();
      return result.numDeletedRows > 0n;
    });
  }

  /** Every model and profile imported from `source`, for comparing with what the source has now. */
  async imported(
    source: string,
  ): Promise<{ models: PrinterModelRecord[]; profiles: PrinterProfileRecord[] }> {
    const models = await this.#models().where('source', '=', source).execute();
    const profiles = await this.#profiles().where('source', '=', source).execute();
    return { models: models.map(toModel), profiles: profiles.map(toProfile) };
  }

  /**
   * Stores a model and its profiles from a catalog source in one transaction, matched by source key:
   * existing rows are updated, new ones created, nothing is deleted (spec 4.12.6). A profile found
   * under another model moves to this one. A picture given in `imageId` replaces the model's: the
   * old one is released and purged unless something else shows it.
   */
  async importModel(input: ImportedModel, now: Date): Promise<ImportResult> {
    const released: string[] = [];
    const result = await this.#db.transaction().execute(async (trx) => {
      const { model } = input;
      const values = {
        ...modelValues(model),
        ...sourceValues(model.source),
        ...(input.imageId === undefined ? {} : { image_id: input.imageId }),
      };
      // An upsert, so imports of the same model running at once update one row instead of failing
      // on the unique source key. `xmax = 0` holds only for a row this statement inserted.
      const stored = await trx
        .insertInto('printer_models')
        .values(values as never)
        .onConflict((oc) =>
          oc.columns(['source', 'source_key']).doUpdateSet({ ...values, updated_at: now }),
        )
        .returning(['id', sql<boolean>`xmax = 0`.as('created')])
        .executeTakeFirstOrThrow();
      const modelId = stored.id;
      if (input.imageId !== undefined) {
        released.push(...(await this.#holdPicture(trx, modelId, input.imageId)));
      }

      const profiles: ImportResult['profiles'] = [];
      for (const profile of input.profiles) {
        const { serviceThumbnails, ...stored } = profile;
        const profileRow = {
          ...profileValues({ ...stored, bed: stored.bed ?? null }),
          ...sourceValues(stored.source),
          model_id: modelId,
        };
        const row = await trx
          .insertInto('printer_profiles')
          .values(profileRow as never)
          .onConflict((oc) => oc.columns(['source', 'source_key']).doUpdateSet(profileRow))
          .returning(['id', sql<boolean>`xmax = 0`.as('created')])
          .executeTakeFirstOrThrow();
        await fillOverrides(trx, 'profile', row.id, { serviceThumbnails }, now);
        profiles.push({ id: row.id, key: profile.source.key, created: row.created });
      }
      released.push(...(await foldModeModels(trx, this.#files, modelId)));
      return { modelId, created: stored.created, profiles };
    });
    await this.#files.purge(released);
    return result;
  }

  async #mustGetModel(id: string): Promise<PrinterModelRecord> {
    const model = await this.getModel(id);
    if (model === null) throw new Error(`Printer model ${id} vanished right after it was stored`);
    return model;
  }

  async #mustGetProfile(id: string): Promise<PrinterProfileRecord> {
    const profile = await this.getProfile(id);
    if (profile === null)
      throw new Error(`Printer profile ${id} vanished right after it was stored`);
    return profile;
  }
}

/** Keeps the model from being deleted until the transaction ends; refuses an unknown one. */
async function lockModel(trx: Transaction<Database>, modelId: string): Promise<void> {
  const model = await trx
    .selectFrom('printer_models')
    .select('id')
    .where('id', '=', modelId)
    .forShare()
    .executeTakeFirst();
  if (model === undefined) throw new ModelRuleError('unknown_model', 'No such printer model');
}

/**
 * Folds the stored copy and mirror models of an imported model into it (IDEX spec 4.4, 4.5): a model
 * of the same source and vendor named after it with " COPY MODE" or " MIRROR MODE", in any case. Its
 * profiles move with their ids kept, take its mode, its bed unless they have their own, and its name
 * as the slicer's model name; its lights and settings move when the model has none of that kind, and
 * the empty model goes. A printer on a profile that is now copy or mirror goes to the single profile
 * of the same nozzles, or keeps its profile when there is none. Returns the pictures it released.
 * Migration 0133 folded what was stored before with the same rule.
 */
async function foldModeModels(
  trx: Transaction<Database>,
  files: FileStore,
  modelId: string,
): Promise<string[]> {
  const modeModels = await sql<{ id: string; mode: ProfileMode }>`
    select mode_model.id,
      case when lower(mode_model.name) = lower(model.name) || ' copy mode'
        then 'copy' else 'mirror' end as mode
    from printer_models model
    join printer_models mode_model
      on mode_model.source = model.source and mode_model.vendor = model.vendor
      and lower(mode_model.name) in (lower(model.name) || ' copy mode',
        lower(model.name) || ' mirror mode')
    where model.id = ${modelId}`.execute(trx);
  const released: string[] = [];
  for (const { id: modeId, mode } of modeModels.rows) {
    await sql`update printer_profiles profile set
        model_id = ${modelId},
        mode = ${mode},
        bed_polygon = case when profile.bed_polygon is null then model.bed_polygon
          else profile.bed_polygon end,
        bed_exclude = case when profile.bed_polygon is null then model.bed_exclude
          else profile.bed_exclude end,
        max_height = case when profile.bed_polygon is null then model.max_height
          else profile.max_height end,
        source_ref = coalesce(profile.source_ref, '{}'::jsonb)
          || jsonb_build_object('model', coalesce(model.source_ref->>'model', model.name))
      from printer_models model
      where model.id = ${modeId} and profile.model_id = ${modeId}`.execute(trx);
    await sql`update light_descriptors set model_id = ${modelId}
      where model_id = ${modeId}
        and not exists (select 1 from light_descriptors own where own.model_id = ${modelId})`.execute(
      trx,
    );
    await sql`update setting_values set target_id = ${modelId}
      where level = 'model' and target_id = ${modeId}
        and not exists (select 1 from setting_values own
          where own.level = 'model' and own.target_id = ${modelId})`.execute(trx);
    await sql`delete from setting_values where level = 'model' and target_id = ${modeId}`.execute(
      trx,
    );
    released.push(
      ...(await files.detach(trx, { consumer: 'printer_model', refId: modeId, role: 'photo' })),
    );
    await trx.deleteFrom('printer_models').where('id', '=', modeId).execute();
  }
  await sql`update printers set profile_id = target.id
    from printer_profiles moved, lateral (
      select candidate.id from printer_profiles candidate
      where candidate.model_id = ${modelId} and candidate.mode = 'single'
        and candidate.variant is not distinct from moved.variant
        and candidate.nozzle_diameters = moved.nozzle_diameters
      order by candidate.name, candidate.id limit 1
    ) target
    where printers.profile_id = moved.id and moved.model_id = ${modelId}
      and moved.mode <> 'single'`.execute(trx);
  return released;
}

/**
 * Refuses a profile a printer cannot be bound to: an unknown one, and a copy or mirror profile with
 * `mode_profile`, since a printer's own profile is single (IDEX spec 3.3). Keeps it from being deleted
 * until the transaction ends.
 */
export async function lockPrinterProfile(
  trx: Transaction<Database>,
  profileId: string,
): Promise<void> {
  const profile = await trx
    .selectFrom('printer_profiles')
    .select('mode')
    .where('id', '=', profileId)
    .forShare()
    .executeTakeFirst();
  if (profile === undefined) throw new ModelRuleError('unknown_profile', 'No such printer profile');
  if (profile.mode !== 'single') {
    throw new ModelRuleError(
      'mode_profile',
      'A printer’s profile must be a single-mode one; copy and mirror profiles come with it',
    );
  }
}
