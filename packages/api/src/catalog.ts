import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  type BedGeometry,
  type CatalogModel,
  CatalogRateLimitError,
  type CatalogRelease,
  type CatalogResolution,
  type CatalogSource,
  CatalogTokenError,
  CatalogUnavailableError,
  type CatalogVendor,
  type Clock,
  type FarmRuntime,
  type ProfileMode,
} from '@plastic-barrel/core';
import {
  detectImageType,
  FileStorageError,
  type FileStore,
  IMAGE_KIND,
  type PrinterModelRecord,
  type PrinterModelRepository,
  type PrinterProfileRecord,
} from '@plastic-barrel/db';

/** A model to import and the nozzle variants wanted with it. */
export interface CatalogPick {
  key: string;
  variants: string[];
}

export type ImportAction = 'create' | 'update' | 'unchanged';

export interface ProfilePreview {
  key: string;
  name: string;
  variant: string;
  /** Single, or the copy or mirror mode the profile prints in (IDEX spec 4.1). */
  mode: ProfileMode;
  action: ImportAction;
  /** Fields that differ from what is stored, for `update`. */
  changes: string[];
  bed: BedGeometry;
  /** Whether the profile's bed differs from its model's, so it keeps one of its own. */
  ownBed: boolean;
}

export interface ModelPreview {
  key: string;
  vendor: string;
  name: string;
  technology: CatalogModel['technology'];
  variants: string[];
  bed: BedGeometry;
  action: ImportAction;
  changes: string[];
  profiles: ProfilePreview[];
}

export interface ImportFailure {
  key: string;
  /** The variant that failed, or null when the whole model did. */
  variant: string | null;
  reason: string;
}

/** Why an import stopped before it was done. */
export interface ImportStop {
  code: 'catalog_rate_limited' | 'catalog_token_rejected' | 'catalog_unavailable';
  message: string;
  retryAt: Date | null;
  tokenUsed: boolean;
}

/** A source's refusal that stops the whole request, as the API answers it. */
export class CatalogStopError extends Error {
  readonly stop: ImportStop;

  constructor(stop: ImportStop) {
    super(stop.message);
    this.name = 'CatalogStopError';
    this.stop = stop;
  }
}

function stopOf(error: unknown): ImportStop | null {
  if (error instanceof CatalogRateLimitError) {
    return {
      code: 'catalog_rate_limited',
      message: error.message,
      retryAt: error.retryAt,
      tokenUsed: error.tokenUsed,
    };
  }
  if (error instanceof CatalogTokenError) {
    return {
      code: 'catalog_token_rejected',
      message: error.message,
      retryAt: null,
      tokenUsed: true,
    };
  }
  if (error instanceof CatalogUnavailableError) {
    return { code: 'catalog_unavailable', message: error.message, retryAt: null, tokenUsed: false };
  }
  return null;
}

/** How long a rate limit is assumed to last when the source does not say. */
const UNKNOWN_LIMIT_MS = 60 * 60 * 1000;

const json = (value: unknown) => JSON.stringify(value);

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return json(a) === json(b);
}

function sameBed(a: BedGeometry | null, b: BedGeometry | null): boolean {
  return json(a) === json(b);
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The release travels with every imported row, so attribution needs no source at hand. */
function withRelease(ref: Record<string, string | null>, release: CatalogRelease) {
  return { ...ref, sourceName: release.name, license: release.license };
}

/** Where the service reports what the API answers leave out. */
export interface CatalogLog {
  warn(details: object, message: string): void;
}

/**
 * The import of printer models from catalog sources (spec 4.12): what a source lists, what an import
 * would change, and the import itself. A source's rate limit stops the request and is announced to
 * the farm once per limit window.
 */
export class CatalogService {
  readonly #sources: Map<string, CatalogSource>;
  readonly #models: PrinterModelRepository;
  readonly #files: FileStore;
  readonly #farm: FarmRuntime;
  readonly #clock: Clock;
  readonly #log: CatalogLog | null;
  readonly #profileValuesFilled: (() => void) | null;
  readonly #announcedUntil = new Map<string, number>();

  constructor(deps: {
    sources: CatalogSource[];
    models: PrinterModelRepository;
    files: FileStore;
    farm: FarmRuntime;
    clock: Clock;
    log?: CatalogLog;
    /** Called after an import filled in values of a profile, such as its thumbnail sizes. */
    profileValuesFilled?: () => void;
  }) {
    this.#sources = new Map(deps.sources.map((source) => [source.id, source]));
    this.#models = deps.models;
    this.#files = deps.files;
    this.#farm = deps.farm;
    this.#clock = deps.clock;
    this.#log = deps.log ?? null;
    this.#profileValuesFilled = deps.profileValuesFilled ?? null;
  }

  has(sourceId: string): boolean {
    return this.#sources.has(sourceId);
  }

  #source(sourceId: string): CatalogSource {
    const source = this.#sources.get(sourceId);
    if (source === undefined) throw new Error(`Unknown catalog source ${sourceId}`);
    return source;
  }

  /** Runs a request against a source; a refusal that stops it becomes a `CatalogStopError`. */
  async #ask<T>(sourceId: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      const stop = stopOf(error);
      if (stop === null) throw error;
      // The answer says only that the source did not answer; the details, such as a local path, go
      // to the log.
      if (stop.code === 'catalog_unavailable') {
        this.#log?.warn({ err: error, source: sourceId }, 'Catalog source did not answer');
      }
      await this.#announce(sourceId, stop);
      throw new CatalogStopError(stop);
    }
  }

  /** One notification per rate limit window, so a page that keeps asking does not flood anyone. */
  async #announce(sourceId: string, stop: ImportStop): Promise<void> {
    if (stop.code !== 'catalog_rate_limited') return;
    const now = this.#clock.now().getTime();
    if (now < (this.#announcedUntil.get(sourceId) ?? 0)) return;
    this.#announcedUntil.set(sourceId, stop.retryAt?.getTime() ?? now + UNKNOWN_LIMIT_MS);
    await this.#farm.announce('catalog_rate_limited', stop.tokenUsed ? 'token' : 'anonymous');
  }

  async vendors(sourceId: string): Promise<{ release: CatalogRelease; vendors: CatalogVendor[] }> {
    const source = this.#source(sourceId);
    return this.#ask(sourceId, async () => ({
      release: await source.release(),
      vendors: await source.vendors(),
    }));
  }

  /** A vendor's models, each with what is already imported from it. */
  async models(sourceId: string, vendorId: string) {
    const source = this.#source(sourceId);
    const { release, models } = await this.#ask(sourceId, async () => ({
      release: await source.release(),
      models: await source.models(vendorId),
    }));
    const imported = await this.#models.imported(sourceId);
    return {
      release,
      models: models.map((model) => {
        const stored = imported.models.find((candidate) => candidate.source?.key === model.key);
        return {
          ...model,
          imported:
            stored === undefined
              ? null
              : {
                  modelId: stored.id,
                  variants: imported.profiles
                    .filter((profile) => profile.modelId === stored.id && profile.variant !== null)
                    .map((profile) => profile.variant as string),
                },
        };
      }),
    };
  }

  async image(sourceId: string, key: string) {
    const source = this.#source(sourceId);
    return this.#ask(sourceId, () => source.image(key));
  }

  async #resolve(sourceId: string, pick: CatalogPick): Promise<CatalogResolution> {
    const source = this.#source(sourceId);
    return this.#ask(sourceId, () => source.resolve(pick.key, pick.variants));
  }

  /** What importing the picks would create and change; nothing is stored. */
  async preview(
    sourceId: string,
    picks: CatalogPick[],
  ): Promise<{ release: CatalogRelease; models: ModelPreview[]; failed: ImportFailure[] }> {
    const source = this.#source(sourceId);
    const release = await this.#ask(sourceId, () => source.release());
    const imported = await this.#models.imported(sourceId);
    const models: ModelPreview[] = [];
    const failed: ImportFailure[] = [];
    for (const pick of picks) {
      let resolution: CatalogResolution;
      try {
        resolution = await this.#resolve(sourceId, pick);
      } catch (error) {
        if (error instanceof CatalogStopError) throw error;
        failed.push({ key: pick.key, variant: null, reason: (error as Error).message });
        continue;
      }
      const picture = await this.#ask(sourceId, () => source.image(pick.key)).catch(
        (error: unknown) => {
          if (error instanceof CatalogStopError) throw error;
          return null;
        },
      );
      models.push(this.#compare(resolution, imported, picture));
      for (const failure of resolution.failed) failed.push({ key: pick.key, ...failure });
    }
    return { release, models, failed };
  }

  #compare(
    { model, profiles }: CatalogResolution,
    imported: { models: PrinterModelRecord[]; profiles: PrinterProfileRecord[] },
    picture: { bytes: Uint8Array } | null,
  ): ModelPreview {
    const stored = imported.models.find((candidate) => candidate.source?.key === model.key);
    const changes: string[] = [];
    if (stored !== undefined) {
      if (stored.vendor !== model.vendor) changes.push('vendor');
      if (stored.name !== model.name) changes.push('name');
      if (stored.technology !== model.technology) changes.push('technology');
      if (!sameList(stored.variants, model.variants)) changes.push('variants');
      if (!sameBed(stored.bed, model.bed)) changes.push('bed');
      // The import stores only a real picture and keeps the old one otherwise; so does the preview.
      const storable =
        picture !== null &&
        picture.bytes.length <= IMAGE_KIND.maxBytes &&
        detectImageType(picture.bytes) !== null;
      if (storable && stored.imageId !== sha256(picture.bytes)) changes.push('picture');
    }
    return {
      key: model.key,
      vendor: model.vendor,
      name: model.name,
      technology: model.technology,
      variants: model.variants,
      bed: model.bed,
      action: stored === undefined ? 'create' : changes.length > 0 ? 'update' : 'unchanged',
      changes,
      profiles: profiles.map((profile) => {
        const ownBed = !sameBed(profile.bed, model.bed);
        const old = imported.profiles.find((candidate) => candidate.source?.key === profile.key);
        const profileChanges: string[] = [];
        if (old !== undefined) {
          if (old.modelId !== stored?.id) profileChanges.push('model');
          if (old.name !== profile.name) profileChanges.push('name');
          if (old.variant !== profile.variant) profileChanges.push('variant');
          if (!sameList(old.nozzleDiameters, profile.nozzleDiameters)) {
            profileChanges.push('nozzleDiameters');
          }
          if (old.nozzleType !== profile.nozzleType) profileChanges.push('nozzleType');
          if (old.gcodeFlavor !== profile.gcodeFlavor) profileChanges.push('gcodeFlavor');
          if (!sameBed(old.bed, ownBed ? profile.bed : null)) profileChanges.push('bed');
          if (old.mode !== (profile.mode ?? 'single')) profileChanges.push('mode');
        }
        return {
          key: profile.key,
          name: profile.name,
          variant: profile.variant,
          mode: profile.mode ?? 'single',
          action: old === undefined ? 'create' : profileChanges.length > 0 ? 'update' : 'unchanged',
          changes: profileChanges,
          bed: profile.bed,
          ownBed,
        };
      }),
    };
  }

  /**
   * Puts a source's picture into the file store; the file store refusing it (not a picture the
   * manager serves, or too big) leaves the model with the picture it has. Any other failure, such as
   * a full disk, is not about the picture and is thrown.
   */
  async #store(bytes: Uint8Array): Promise<string | undefined> {
    try {
      return (await this.#files.put(Readable.from([bytes]), IMAGE_KIND)).sha256;
    } catch (error) {
      if (
        error instanceof FileStorageError &&
        (error.code === 'file_type_not_allowed' || error.code === 'file_too_large')
      ) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Imports the picks one model at a time, each in its own transaction (spec 4.12.2). A model whose
   * picture cannot be fetched, or that has none in the source, keeps the picture it has, such as one
   * uploaded by hand. A refusal of the source stops the import; what was stored until then stays.
   */
  async import(sourceId: string, picks: CatalogPick[]) {
    const source = this.#source(sourceId);
    const release = await this.#ask(sourceId, () => source.release());
    const imported: Array<{
      key: string;
      modelId: string;
      created: boolean;
      profiles: Array<{ key: string; id: string; created: boolean }>;
    }> = [];
    const failed: ImportFailure[] = [];
    let stopped: ImportStop | null = null;
    for (const pick of picks) {
      try {
        const { model, profiles, failed: variants } = await this.#resolve(sourceId, pick);
        let imageId: string | undefined;
        try {
          const picture = await this.#ask(sourceId, () => source.image(pick.key));
          // The source has no picture: whatever the model shows now stays.
          imageId = picture === null ? undefined : await this.#store(picture.bytes);
        } catch (error) {
          if (error instanceof CatalogStopError && error.stop.code !== 'catalog_unavailable') {
            throw error;
          }
          // Without the picture the model is still worth storing; an earlier picture stays.
          imageId = undefined;
        }
        const result = await this.#models.importModel(
          {
            model: {
              vendor: model.vendor,
              name: model.name,
              technology: model.technology,
              variants: model.variants,
              bed: model.bed,
              source: { id: sourceId, key: model.key, ref: withRelease(model.ref, release) },
            },
            profiles: profiles.map((profile) => ({
              name: profile.name,
              variant: profile.variant,
              nozzleDiameters: profile.nozzleDiameters,
              nozzleType: profile.nozzleType,
              gcodeFlavor: profile.gcodeFlavor,
              bed: sameBed(profile.bed, model.bed) ? null : profile.bed,
              mode: profile.mode ?? 'single',
              serviceThumbnails: profile.thumbnails ?? null,
              source: { id: sourceId, key: profile.key, ref: withRelease(profile.ref, release) },
            })),
            ...(imageId === undefined ? {} : { imageId }),
          },
          this.#clock.now(),
        );
        imported.push({ key: pick.key, ...result });
        for (const failure of variants) failed.push({ key: pick.key, ...failure });
      } catch (error) {
        if (error instanceof CatalogStopError) {
          stopped = error.stop;
          break;
        }
        failed.push({ key: pick.key, variant: null, reason: (error as Error).message });
      }
    }
    if (imported.length > 0) {
      await this.#farm.refreshAll();
      this.#profileValuesFilled?.();
    }
    return { release, imported, failed, stopped };
  }
}
