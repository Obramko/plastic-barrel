import {
  type CatalogImage,
  type CatalogModel,
  CatalogNotFoundError,
  type CatalogProfile,
  type CatalogRef,
  type CatalogRelease,
  type CatalogResolution,
  type CatalogSource,
  type CatalogVendor,
  type ProfileMode,
} from '@plastic-barrel/core';
import {
  defaultVariant,
  OrcaFormatError,
  type OrcaJson,
  type OrcaModel,
  type OrcaPreset,
  parseJson,
  parseModel,
  parseVendorIndex,
  presetFrom,
  resolveChain,
  type VendorEntry,
  type VendorIndex,
} from './parse.ts';
import { gitBlobSha, type OrcaSnapshot, type OrcaTransport } from './transport.ts';

const COVER = '_cover.png';
const PROFILES = 'resources/profiles';

/** A model key is `<vendor>/<model name>`; vendor ids are folder names and hold no slash. */
function splitKey(key: string): { vendor: string; name: string } {
  const slash = key.indexOf('/');
  if (slash <= 0) throw new CatalogNotFoundError(`Not an Orca model key: ${key}`);
  return { vendor: key.slice(0, slash), name: key.slice(slash + 1) };
}

/**
 * Lets only a file that is not what it should be be skipped. Anything else, such as a rate limit, a
 * refused token or a source that cannot be reached, stops the whole request.
 */
function rethrowUnlessFormat(error: unknown): void {
  if (!(error instanceof OrcaFormatError)) throw error;
}

const MODE_SUFFIXES: ReadonlyArray<readonly [string, Exclude<ProfileMode, 'single'>]> = [
  [' copy mode', 'copy'],
  [' mirror mode', 'mirror'],
];

/**
 * The mode of an Orca model named after another one with " COPY MODE" or " MIRROR MODE", in any case
 * (IDEX spec 4.1), and the name of that other model when the vendor has it; null for any other name.
 */
function modeOf(
  name: string,
  vendorModels: readonly string[],
): { mode: Exclude<ProfileMode, 'single'>; single: string | null } | null {
  const lower = name.toLowerCase();
  for (const [suffix, mode] of MODE_SUFFIXES) {
    if (!lower.endsWith(suffix)) continue;
    const base = lower.slice(0, -suffix.length);
    const single = vendorModels.find((candidate) => candidate.toLowerCase() === base) ?? null;
    return { mode, single };
  }
  return null;
}

/** Within one vendor folder, `sub_path` is relative to it. */
function vendorPath(vendor: string, subPath: string): string {
  return `${vendor}/${subPath}`;
}

/** What one read of a vendor needs: its index and memoised file reads. */
class VendorReader {
  readonly #source: OrcaCatalogSource;
  readonly snapshot: OrcaSnapshot;
  readonly vendor: string;
  readonly index: VendorIndex;
  readonly #json = new Map<string, Promise<{ json: OrcaJson; blobSha: string }>>();

  constructor(
    source: OrcaCatalogSource,
    snapshot: OrcaSnapshot,
    vendor: string,
    index: VendorIndex,
  ) {
    this.#source = source;
    this.snapshot = snapshot;
    this.vendor = vendor;
    this.index = index;
  }

  file(subPath: string): Promise<{ json: OrcaJson; blobSha: string }> {
    let pending = this.#json.get(subPath);
    if (pending === undefined) {
      const path = vendorPath(this.vendor, subPath);
      pending = this.#source.transport
        .read(this.snapshot, path)
        .then((bytes) => ({ json: parseJson(bytes, path), blobSha: gitBlobSha(bytes) }));
      this.#json.set(subPath, pending);
    }
    return pending;
  }

  async model(entry: VendorEntry): Promise<OrcaModel> {
    return parseModel((await this.file(entry.subPath)).json, entry.subPath);
  }

  async preset(name: string): Promise<{ preset: OrcaPreset; blobSha: string; subPath: string }> {
    const byName = (presetName: string) =>
      this.index.presets.find((candidate) => candidate.name === presetName);
    const { values, chain } = await resolveChain(name, async (presetName) => {
      const entry = byName(presetName);
      if (entry === undefined || !this.snapshot.files.has(vendorPath(this.vendor, entry.subPath))) {
        return null;
      }
      return (await this.file(entry.subPath)).json;
    });
    const entry = byName(name) as VendorEntry;
    return {
      preset: presetFrom(values, chain),
      blobSha: (await this.file(entry.subPath)).blobSha,
      subPath: entry.subPath,
    };
  }

  /**
   * The preset of one nozzle variant. Orca usually names them `<model> <variant> nozzle`, so that
   * one is tried first, then the presets whose name starts with the model's; only then every other
   * selectable preset of the vendor, since some vendors name theirs differently. Throws when none
   * belongs to the model and variant.
   */
  async presetFor(
    model: string,
    variant: string,
  ): Promise<{ preset: OrcaPreset; blobSha: string; subPath: string }> {
    const conventional = `${model} ${variant} nozzle`;
    const all = this.index.presets.map((entry) => entry.name);
    const likely = [
      ...all.filter((name) => name === conventional),
      ...all.filter((name) => name !== conventional && name.startsWith(model)),
    ];
    const rest = all.filter((name) => !likely.includes(name));
    // The conventional preset's error says most about what is wrong.
    let firstError: unknown = null;
    for (const name of [...likely, ...rest]) {
      try {
        if (!likely.includes(name) && !(await this.#selectable(name))) continue;
        const found = await this.preset(name);
        if (found.preset.model === model && found.preset.variant === variant) return found;
      } catch (error) {
        // Only a broken preset is a reason to look further; a source that stopped answering is not.
        rethrowUnlessFormat(error);
        if (likely.includes(name)) firstError ??= error;
      }
    }
    if (firstError instanceof Error) throw firstError;
    throw new OrcaFormatError(`No preset for the ${variant} nozzle of ${model}`);
  }

  /** Whether a preset is one a person can pick, not a base marked `instantiation: "false"`. */
  async #selectable(name: string): Promise<boolean> {
    const entry = this.index.presets.find((candidate) => candidate.name === name);
    if (entry === undefined || !this.snapshot.files.has(vendorPath(this.vendor, entry.subPath))) {
      return false;
    }
    return (await this.file(entry.subPath)).json.instantiation !== 'false';
  }

  ref(subPath: string, blobSha: string, extra: CatalogRef): CatalogRef {
    const path = vendorPath(this.vendor, subPath);
    return {
      vendor: this.vendor,
      vendorVersion: this.index.version,
      path: `${PROFILES}/${path}`,
      url: this.#source.transport.fileUrl(this.snapshot, path),
      release: this.snapshot.release.label,
      commit: this.snapshot.release.commit,
      blobSha,
      ...extra,
    };
  }
}

/**
 * Orca Slicer's printer database as a catalog source (ADR 0012). Vendors are the index files at the
 * top of `resources/profiles` that have a `machine` folder; their names are the file names. Model
 * pictures are the `<model>_cover.png` files; bed textures and 3D bed models are never read.
 */
export class OrcaCatalogSource implements CatalogSource {
  readonly id = 'orca';
  readonly transport: OrcaTransport;

  constructor(transport: OrcaTransport) {
    this.transport = transport;
  }

  async release(): Promise<CatalogRelease> {
    return (await this.transport.snapshot()).release;
  }

  async vendors(): Promise<CatalogVendor[]> {
    const { files } = await this.transport.snapshot();
    const withMachines = new Set<string>();
    for (const path of files.keys()) {
      const [vendor, folder] = path.split('/');
      if (vendor !== undefined && folder === 'machine') withMachines.add(vendor);
    }
    const vendors = new Map<string, string[]>();
    for (const path of files.keys()) {
      const vendor = /^([^/]+)\.json$/.exec(path)?.[1];
      if (vendor !== undefined && withMachines.has(vendor)) vendors.set(vendor, []);
    }
    for (const path of files.keys()) {
      const [vendor, file, ...rest] = path.split('/');
      if (vendor === undefined || file === undefined || rest.length > 0) continue;
      if (file.endsWith(COVER)) vendors.get(vendor)?.push(file.slice(0, -COVER.length));
    }
    return [...vendors]
      .map(([id, models]) => ({ id, name: id, models: models.sort() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async #vendor(vendor: string): Promise<VendorReader> {
    const snapshot = await this.transport.snapshot();
    const indexPath = `${vendor}.json`;
    if (vendor.includes('/') || !snapshot.files.has(indexPath)) {
      throw new CatalogNotFoundError(`Orca has no vendor ${vendor}`);
    }
    const index = parseVendorIndex(
      parseJson(await this.transport.read(snapshot, indexPath), indexPath),
    );
    return new VendorReader(this, snapshot, vendor, index);
  }

  #hasCover(snapshot: OrcaSnapshot, vendor: string, model: string): boolean {
    return snapshot.files.has(`${vendor}/${model}${COVER}`);
  }

  /** The models of a vendor whose files exist, by name. */
  #present(reader: VendorReader): string[] {
    return reader.index.models
      .filter((entry) => reader.snapshot.files.has(vendorPath(reader.vendor, entry.subPath)))
      .map((entry) => entry.name);
  }

  /**
   * The vendor's models, without the copy and mirror models of a model it has: those come with that
   * model as its mode profiles (IDEX spec 4.2).
   */
  async models(vendorId: string): Promise<CatalogModel[]> {
    const reader = await this.#vendor(vendorId);
    const present = this.#present(reader);
    const models = await Promise.all(
      reader.index.models.map(async (entry): Promise<CatalogModel | null> => {
        if (!reader.snapshot.files.has(vendorPath(vendorId, entry.subPath))) return null;
        if (modeOf(entry.name, present)?.single != null) return null;
        try {
          const model = await reader.model(entry);
          return {
            key: `${vendorId}/${model.name}`,
            vendor: vendorId,
            name: model.name,
            technology: model.technology,
            variants: model.variants,
            hasImage: this.#hasCover(reader.snapshot, vendorId, model.name),
          };
        } catch (error) {
          // A model file Orca itself could not read is left out of the list; a source that stopped
          // answering ends the list instead of shortening it.
          rethrowUnlessFormat(error);
          return null;
        }
      }),
    );
    return models
      .filter((model): model is CatalogModel => model !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async resolve(modelKey: string, variants: readonly string[]): Promise<CatalogResolution> {
    const { vendor, name } = splitKey(modelKey);
    const reader = await this.#vendor(vendor);
    const entry = reader.index.models.find((candidate) => candidate.name === name);
    if (entry === undefined) throw new CatalogNotFoundError(`Orca has no model ${modelKey}`);
    const model = await reader.model(entry);
    const modelFile = await reader.file(entry.subPath);

    // The model's bed is its default variant's; when that preset is broken, the next one's.
    const first = defaultVariant(model.variants);
    const order = [
      ...(first === null ? [] : [first]),
      ...model.variants.filter((v) => v !== first),
    ];
    let bed: OrcaPreset['bed'] | null = null;
    let bedError: unknown = null;
    for (const variant of order) {
      try {
        bed = (await reader.presetFor(model.name, variant)).preset.bed;
        break;
      } catch (error) {
        rethrowUnlessFormat(error);
        bedError ??= error;
      }
    }
    if (bed === null) {
      throw bedError instanceof Error
        ? bedError
        : new OrcaFormatError(`${model.name} has no nozzle variants`);
    }

    // A model's copy and mirror models come with it as profiles of their mode (IDEX spec 4.1); a
    // mode model without its single-mode model stays a model whose profiles carry its mode (4.3).
    const present = this.#present(reader);
    const ownMode = modeOf(model.name, present)?.mode ?? 'single';
    const modeModels = await Promise.all(
      reader.index.models
        .filter((candidate) => modeOf(candidate.name, present)?.single === model.name)
        .map(async (candidate) => ({
          model: await reader.model(candidate),
          mode: modeOf(candidate.name, present)?.mode ?? 'copy',
        })),
    );

    const profiles: CatalogProfile[] = [];
    const failed: CatalogResolution['failed'] = [];
    const add = async (
      of: OrcaModel,
      variant: string,
      mode: ProfileMode,
      folded: boolean,
    ): Promise<void> => {
      try {
        const { preset, blobSha, subPath } = await reader.presetFor(of.name, variant);
        profiles.push({
          key: `${vendor}/${preset.name}`,
          name: preset.name,
          variant,
          nozzleDiameters: preset.nozzleDiameters,
          nozzleType: preset.nozzleType,
          gcodeFlavor: preset.gcodeFlavor,
          bed: preset.bed,
          thumbnails: preset.thumbnails,
          mode,
          ref: reader.ref(subPath, blobSha, {
            preset: preset.name,
            variant,
            settingId: preset.settingId,
            inherits: preset.chain.length > 1 ? preset.chain.slice(1).join(' > ') : null,
            // The slicer's own name of a folded mode model, which its files give as their printer.
            ...(folded ? { model: of.name } : {}),
          }),
        });
      } catch (error) {
        rethrowUnlessFormat(error);
        failed.push({ variant, reason: (error as Error).message });
      }
    };
    for (const variant of new Set(variants)) {
      if (!model.variants.includes(variant)) {
        failed.push({ variant, reason: `${model.name} has no ${variant} nozzle variant` });
        continue;
      }
      await add(model, variant, ownMode, false);
      for (const modeModel of modeModels) {
        if (modeModel.model.variants.includes(variant)) {
          await add(modeModel.model, variant, modeModel.mode, true);
        }
      }
    }

    return {
      model: {
        key: modelKey,
        vendor,
        name: model.name,
        technology: model.technology,
        variants: model.variants,
        hasImage: this.#hasCover(reader.snapshot, vendor, model.name),
        bed,
        ref: reader.ref(entry.subPath, modelFile.blobSha, {
          model: model.name,
          modelId: model.modelId,
        }),
      },
      profiles,
      failed,
    };
  }

  async image(modelKey: string): Promise<CatalogImage | null> {
    const { vendor, name } = splitKey(modelKey);
    const snapshot = await this.transport.snapshot();
    const path = `${vendor}/${name}${COVER}`;
    if (!snapshot.files.has(path)) return null;
    return { bytes: await this.transport.read(snapshot, path), mediaType: 'image/png' };
  }
}
