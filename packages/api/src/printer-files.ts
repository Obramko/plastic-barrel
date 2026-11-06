import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type GcodeEntry,
  type GcodeFolderFile,
  NO_OVERRIDES,
  type PrinterAdapter,
  PrinterFileError,
  type PrinterFileRecord,
  PrinterUploadError,
  pathTokens,
  placeFile,
  printerPath,
  resolvePrinterSettings,
  sameEntry,
  templateHasVersion,
  transliterate,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  CustomerRepository,
  FileStore,
  PlateFileRepository,
  PlateRepository,
  PrinterFileRepository,
  PrinterModelRepository,
  PrinterRepository,
  ProductRepository,
  SettingsRepository,
  StoredFile,
  StoredPlateVersion,
} from '@plastic-barrel/db';

/** A printer this server may not write to (R1). */
export class PrintWritesOffError extends Error {}

/** A file the manager has no record of, or one that changed since. */
export class FileNotRecordedError extends Error {}

/** A file the printer prints or holds paused now. */
export class FilePrintingError extends Error {}

/** A version without the file it would need on a printer. */
export class VersionFileMissingError extends Error {}

/** A printer or version the caller named does not exist. */
export class PrinterFileLookupError extends Error {
  readonly what: 'printer' | 'version';

  constructor(what: 'printer' | 'version') {
    super(`No such ${what}`);
    this.what = what;
  }
}

interface PathDeps {
  settings: SettingsRepository;
  models: PrinterModelRepository;
  products: ProductRepository;
  customers: CustomerRepository;
  colours: ColourRepository;
}

/**
 * The path of a version's file under the template and prefix, with `.gcode` (M2b spec 3.1). The
 * farm's prefix and UTF-8 names, unless `printer` says what one printer resolves them to.
 */
export async function versionPath(
  deps: PathDeps,
  plate: { name: string; printerProfileId: string },
  version: StoredPlateVersion,
  printer?: { prefix: string; utf8: boolean },
  template?: string,
): Promise<string> {
  const settings = effectiveSettings(await deps.settings.farm(), {});
  const [profiles, products, customers, filamentProfiles] = await Promise.all([
    deps.models.listProfiles(),
    deps.products.list(),
    deps.customers.list(),
    deps.colours.listProfiles({ printerProfileId: plate.printerProfileId }),
  ]);
  const customerNames = new Map(customers.map((customer) => [customer.id, customer.name]));
  const materials = new Map(filamentProfiles.map((profile) => [profile.id, profile.material]));
  const tokens = pathTokens({
    plateName: plate.name,
    versionNumber: version.number,
    versionCreatedAt: version.createdAt,
    timeZone: settings.timeZone,
    profileName: profiles.find((profile) => profile.id === plate.printerProfileId)?.name ?? '',
    slotMaterials: version.slots.map((slot) => materials.get(slot.filamentProfileId) ?? ''),
    products: products.map((product) => ({
      name: product.name,
      customerName:
        product.customerId === null ? null : (customerNames.get(product.customerId) ?? null),
      partIds: product.lines.map((line) => line.partId),
    })),
    yieldedPartIds: Object.keys(version.yields),
    sharedFolderName: settings.sharedFolderName,
  });
  const prefix = printer?.prefix ?? settings.printerPathPrefix;
  const path = printerPath(
    template ?? settings.printerPathTemplate,
    prefix,
    tokens,
    printer?.utf8 ?? true,
  );
  return `${path}.gcode`;
}

/** At most `limit()` holders at a time, first come first served; the limit is read at each turn. */
class Turns {
  readonly #limit: () => Promise<number>;
  readonly #waiting: Array<() => void> = [];
  #running = 0;

  constructor(limit: () => Promise<number>) {
    this.#limit = limit;
  }

  async run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const limit = await this.#limit();
    if (this.#running >= limit) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#running += 1;
    }
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = this.#waiting.shift();
      if (next === undefined) this.#running -= 1;
      else next();
    }
  }
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** One folder of a printer as the API shows it. */
export interface PrinterFolder {
  dir: string;
  folders: Array<{ name: string; managed: boolean }>;
  files: Array<
    Omit<GcodeFolderFile, 'thumbnailPath' | 'modifiedAt'> & {
      name: string;
      modifiedAt: string;
      recorded: {
        versionId: string;
        plateId: string;
        plateName: string;
        versionNumber: number;
      } | null;
      /** A file the manager took over from the printer (R16). */
      adopted: boolean;
      /** Where the manager would put an adopted file that lies elsewhere; null otherwise. */
      wanted: string | null;
      thumbnailUrl: string | null;
    }
  >;
}

export interface PrinterFileDeps extends PathDeps {
  farm: FarmRuntime;
  adapters: (printerId: string) => PrinterAdapter | null;
  printers: PrinterRepository;
  printerFiles: PrinterFileRepository;
  plates: PlateRepository;
  files: FileStore;
  plateFiles: PlateFileRepository;
  clock: Clock;
  /** Whether this server may write to the printer (R1). */
  writesAllowed: (printerId: string) => Promise<boolean>;
}

/** Puts versions' files on printers and remembers what it put where (M2b spec 3.2 and 3.3). */
export class PrinterFileService {
  readonly #deps: PrinterFileDeps;
  readonly #turns: Turns;

  constructor(deps: PrinterFileDeps) {
    this.#deps = deps;
    this.#turns = new Turns(
      async () => effectiveSettings(await deps.settings.farm(), {}).printerUploadConcurrency,
    );
  }

  /** Puts the version's marked file on the printer (3.2) and returns the recorded path. */
  async ensure(
    printerId: string,
    versionId: string,
    signal: AbortSignal,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; uploaded: boolean }> {
    await this.#checkWrites(printerId);
    return this.#put(printerId, versionId, signal, () => true, onProgress);
  }

  /** Records a file imported from the printer as the version's, while it is still that file (R16). */
  async adopt(input: {
    printerId: string;
    path: string;
    versionId: string;
    sha256: string;
  }): Promise<void> {
    const { printerId, path, versionId, sha256 } = input;
    const adapter = this.#deps.adapters(printerId);
    const original = await this.#deps.files.stat(sha256);
    if (adapter === null || original === null) return;
    let entry: GcodeEntry | undefined;
    try {
      const listing = await this.#listing(adapter, [path]);
      entry = listing.find((candidate) => candidate.path === path);
    } catch (error) {
      // A printer away now only means a start there uploads the marked file.
      if (error instanceof PrinterFileError) return;
      throw error;
    }
    if (entry === undefined || entry.sizeBytes !== original.sizeBytes) return;
    await this.#record(printerId, {
      path,
      versionId,
      plateId: null,
      sha256,
      sizeBytes: entry.sizeBytes,
      modifiedAt: entry.modifiedAt,
      origin: 'adopted',
    });
  }

  /** Adopted files away from the template's path, unless an uploaded copy of the version is there. */
  async misplaced(
    printerId: string,
  ): Promise<Array<{ path: string; versionId: string; wanted: string }>> {
    const records = await this.#deps.printerFiles.forPrinter(printerId);
    const copied = new Set(
      records.flatMap((record) => (record.origin === 'uploaded' ? [record.versionId] : [])),
    );
    const found = [];
    for (const { path, versionId, origin } of records) {
      if (origin !== 'adopted' || versionId === null || copied.has(versionId)) continue;
      const wanted = await this.previewPath(printerId, versionId);
      if (wanted !== path) found.push({ path, versionId, wanted });
    }
    return found;
  }

  /** Renames a recorded file on the printer to the template's path, checked as an upload is. */
  async move(printerId: string, path: string): Promise<{ path: string }> {
    await this.#checkWrites(printerId);
    const adapter = this.#adapter(printerId);
    const record = await this.#movable(printerId, adapter, path);
    const { version, plate } = await this.#version(record.versionId);
    const wanted = await this.previewPath(printerId, record.versionId);
    if (wanted === path) return { path };
    const records = await this.#deps.printerFiles.forPrinter(printerId);
    const placement = placeFile({
      wanted,
      version: {
        id: record.versionId,
        plateId: plate.id,
        number: version.number,
        sha256: record.sha256,
      },
      templateHasVersion: templateHasVersion(await this.#template()),
      listing: await this.#listing(adapter, [wanted, path]),
      records: records.filter((candidate) => candidate.path !== path),
      busyPath: this.#busyPath(printerId),
    });
    if (placement.kind === 'present') return { path: placement.path };
    if (adapter.moveGcode === undefined) {
      throw new PrinterUploadError('unavailable', 'This printer does not move files');
    }
    const entry = await adapter.moveGcode(
      path,
      placement.path,
      await this.#deps.printerFiles.paths(printerId),
    );
    await this.#record(printerId, {
      ...record,
      path: entry.path,
      sizeBytes: entry.sizeBytes,
      modifiedAt: entry.modifiedAt,
    });
    await this.#deps.printerFiles.forget(printerId, path);
    return { path: entry.path };
  }

  /** Uploads the marked file to the template's path and leaves the file at `path` where it is. */
  async copy(printerId: string, path: string, signal: AbortSignal): Promise<{ path: string }> {
    await this.#checkWrites(printerId);
    const record = await this.#movable(printerId, this.#adapter(printerId), path);
    const wanted = await this.previewPath(printerId, record.versionId);
    if (wanted === path) return { path };
    const placed = await this.#put(
      printerId,
      record.versionId,
      signal,
      (candidate) => candidate.path !== path,
    );
    return { path: placed.path };
  }

  async #checkWrites(printerId: string): Promise<void> {
    if (!(await this.#deps.writesAllowed(printerId))) {
      throw new PrintWritesOffError(`Printing from the manager is off for ${printerId}`);
    }
  }

  /** The record of a file a person may move or copy now: known, unchanged and not printing. */
  async #movable(
    printerId: string,
    adapter: PrinterAdapter,
    path: string,
  ): Promise<PrinterFileRecord & { versionId: string }> {
    const records = await this.#deps.printerFiles.forPrinter(printerId);
    const record = records.find((candidate) => candidate.path === path);
    const listing = record === undefined ? [] : await this.#listing(adapter, [path]);
    const entry = listing.find((candidate) => candidate.path === path);
    if (record === undefined || record.versionId === null || !sameEntry(record, entry)) {
      throw new FileNotRecordedError(`The manager does not know ${path}`);
    }
    if (path === this.#busyPath(printerId)) throw new FilePrintingError(`${path} is printing`);
    return { ...record, versionId: record.versionId };
  }

  async #put(
    printerId: string,
    versionId: string,
    signal: AbortSignal,
    counts: (record: PrinterFileRecord) => boolean,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; uploaded: boolean }> {
    const { version, plate } = await this.#version(versionId);
    const { marked } = await this.#deps.plateFiles.files(versionId);
    if (marked === null)
      throw new VersionFileMissingError(`Version ${versionId} has no marked file`);
    const wanted = await this.previewPath(printerId, versionId);
    const adapter = this.#adapter(printerId);
    return this.#turns.run(signal, async () => {
      const records = (await this.#deps.printerFiles.forPrinter(printerId)).filter(counts);
      const own = records.filter((record) => record.versionId === versionId);
      const placement = placeFile({
        wanted,
        version: { id: versionId, plateId: plate.id, number: version.number, sha256: marked },
        templateHasVersion: templateHasVersion(await this.#template()),
        listing: await this.#listing(adapter, [wanted, ...own.map((record) => record.path)]),
        records,
        busyPath: this.#busyPath(printerId),
      });
      if (placement.kind === 'present') return { path: placement.path, uploaded: false };
      const stored = await this.#deps.files.stat(marked);
      if (stored === null) throw new VersionFileMissingError(`The bytes of ${marked} are gone`);
      const send = () =>
        adapter.uploadGcode?.({
          path: placement.path,
          open: () => this.#read(stored),
          sizeBytes: stored.sizeBytes,
          sha256: marked,
          signal,
          ...(onProgress === undefined
            ? {}
            : { onProgress: (sent: number) => onProgress(sent, stored.sizeBytes) }),
        }) ?? Promise.reject(new PrinterUploadError('unavailable', 'This printer takes no files'));
      // A damaged transfer is tried once more (M2b spec 3.3).
      const entry = await send().catch((error: unknown) => {
        if (error instanceof PrinterUploadError && error.code === 'checksum') return send();
        throw error;
      });
      await this.#record(printerId, {
        path: entry.path,
        versionId,
        plateId: plate.id,
        sha256: marked,
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
        origin: 'uploaded',
      });
      return { path: entry.path, uploaded: true };
    });
  }

  /** One folder of the printer's files, with the plate version the manager knows each as. */
  async folder(printerId: string, dir: string): Promise<PrinterFolder> {
    const adapter = this.#adapter(printerId);
    if (adapter.gcodeFolder === undefined) {
      throw new PrinterFileError('unavailable', 'This printer keeps no files');
    }
    const [listed, records, prefix, misplaced] = await Promise.all([
      adapter.gcodeFolder(dir),
      this.#deps.printerFiles.forPrinter(printerId),
      this.#managedPrefix(printerId),
      this.misplaced(printerId),
    ]);
    const wanted = new Map(misplaced.map((file) => [file.path, file.wanted]));
    const byPath = new Map(records.map((record) => [record.path, record]));
    const managed = (folder: string) =>
      prefix !== '' && (folder === prefix || folder.startsWith(`${prefix}/`));
    const files = await Promise.all(
      listed.files.map(async (file) => {
        const known = byPath.get(file.path);
        const record = known !== undefined && sameEntry(known, file) ? known : null;
        const { thumbnailPath, modifiedAt, ...rest } = file;
        return {
          ...rest,
          name: file.path.slice(file.path.lastIndexOf('/') + 1),
          modifiedAt: modifiedAt.toISOString(),
          recorded: record === null ? null : await this.#known(record),
          adopted: record?.origin === 'adopted',
          wanted: record === null ? null : (wanted.get(file.path) ?? null),
          thumbnailUrl:
            thumbnailPath === null
              ? null
              : `/api/printers/${printerId}/gcode-files/thumbnail?path=${encodeURIComponent(file.path)}`,
        };
      }),
    );
    return {
      dir,
      folders: listed.folders.map((name) => ({
        name,
        managed: managed(dir === '' ? name : `${dir}/${name}`),
      })),
      files,
    };
  }

  /** The bytes of a file's thumbnail with their type; null for a file without one. */
  async thumbnail(
    printerId: string,
    path: string,
  ): Promise<{ bytes: AsyncIterable<Uint8Array>; mediaType: string } | null> {
    const adapter = this.#adapter(printerId);
    const listed = await adapter.gcodeFolder?.(folderOf(path));
    const file = listed?.files.find((candidate) => candidate.path === path);
    if (file?.thumbnailPath == null) return null;
    return {
      bytes: await this.download(printerId, file.thumbnailPath),
      mediaType: /\.jpe?g$/i.test(file.thumbnailPath) ? 'image/jpeg' : 'image/png',
    };
  }

  /** Streams a file off the printer; a read, so `writesAllowed` does not apply. */
  download(printerId: string, path: string): Promise<AsyncIterable<Uint8Array>> {
    const adapter = this.#adapter(printerId);
    if (adapter.downloadGcode === undefined) {
      return Promise.reject(new PrinterFileError('unavailable', 'This printer keeps no files'));
    }
    return adapter.downloadGcode(path);
  }

  /** The path the template and the printer's prefix and names give a version, with `.gcode`. */
  async previewPath(printerId: string, versionId: string): Promise<string> {
    const { version, plate } = await this.#version(versionId);
    return versionPath(this.#deps, plate, version, await this.#pathSettings(printerId));
  }

  async #pathSettings(printerId: string): Promise<{ prefix: string; utf8: boolean }> {
    const printer = await this.#deps.printers.get(printerId);
    if (printer === null) throw new PrinterFileLookupError('printer');
    const overrides = await this.#deps.settings.printerOverrides([printer]);
    const resolved = resolvePrinterSettings(
      await this.#deps.settings.farm(),
      overrides.get(printerId) ?? NO_OVERRIDES,
    );
    return {
      prefix: resolved.printerPathPrefix.value,
      utf8: resolved.printerFileNamesUtf8.value === 'on',
    };
  }

  /** The printer's path prefix as it appears on the printer, without its slashes. */
  async #managedPrefix(printerId: string): Promise<string> {
    const { prefix, utf8 } = await this.#pathSettings(printerId);
    return (utf8 ? prefix : transliterate(prefix)).replace(/^\/+|\/+$/g, '');
  }

  /** The plate and version of a record, when they still exist. */
  async #known(record: PrinterFileRecord): Promise<PrinterFolder['files'][number]['recorded']> {
    if (record.versionId === null) return null;
    const version = await this.#deps.plates.version(record.versionId);
    const plate = version === null ? null : await this.#deps.plates.get(version.plateId);
    if (version === null || plate === null) return null;
    return {
      versionId: version.id,
      plateId: plate.id,
      plateName: plate.name,
      versionNumber: version.number,
    };
  }

  async #version(versionId: string) {
    const version = await this.#deps.plates.version(versionId);
    const plate = version === null ? null : await this.#deps.plates.get(version.plateId);
    if (version === null || plate === null) throw new PrinterFileLookupError('version');
    return { version, plate };
  }

  async #template(): Promise<string> {
    return effectiveSettings(await this.#deps.settings.farm(), {}).printerPathTemplate;
  }

  #adapter(printerId: string): PrinterAdapter {
    const adapter = this.#deps.adapters(printerId);
    if (adapter === null) throw new PrinterFileLookupError('printer');
    return adapter;
  }

  /** The folders of these paths, each read once. */
  async #listing(adapter: PrinterAdapter, paths: string[]): Promise<GcodeEntry[]> {
    const folders = [...new Set(paths.map(folderOf))];
    const listed = await Promise.all(
      folders.map((folder) => adapter.gcodeDirectory?.(folder) ?? Promise.resolve([])),
    );
    return listed.flat();
  }

  /** The file the printer prints or holds paused now. */
  #busyPath(printerId: string): string | null {
    const job = this.#deps.farm.view(printerId)?.snapshot.job;
    if (job === undefined) return null;
    return job.state === 'printing' || job.state === 'paused' ? job.filename : null;
  }

  async *#read(file: StoredFile): AsyncIterable<Uint8Array> {
    yield* await this.#deps.files.open(file);
  }

  #record(printerId: string, record: PrinterFileRecord): Promise<void> {
    return this.#deps.printerFiles.record(printerId, record, this.#deps.clock.now());
  }
}

/** What a template and prefix give the newest version of the farm's plates, or a made-up one. */
export async function samplePath(
  deps: PathDeps & { plates: PlateRepository },
  template: string,
  prefix: string,
): Promise<string> {
  const plates = await deps.plates.list();
  const plate = plates.findLast((candidate) => candidate.versions.length > 0);
  const version = plate?.versions.at(-1);
  if (plate === undefined || version === undefined) {
    const tokens = {
      plate: 'Wand handles x4',
      version: 3,
      profile: 'Cat Tower 0.4',
      customer: 'Cat Café',
      product: 'Cat wand toy',
      material: 'PLA',
      date: '2026-11-05',
    };
    return `${printerPath(template, prefix, tokens, true)}.gcode`;
  }
  return versionPath(deps, plate, version, { prefix, utf8: true }, template);
}
