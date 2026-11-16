import { createHash } from 'node:crypto';
import {
  type CheckedUploadPath,
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type GcodeEntry,
  type GcodeFolderFile,
  NO_OVERRIDES,
  oneOffPath,
  type PrinterAdapter,
  PrinterFileError,
  type PrinterFileRecord,
  PrinterUploadError,
  pathTokens,
  placeFile,
  placeOneOffFile,
  placeServiceFile,
  printerPath,
  resolvePrinterSettings,
  type ServiceAction,
  type ServicePlacement,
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
  PlateUploadRepository,
  PrinterFileRepository,
  PrinterModelRepository,
  PrinterRepository,
  PrintRunRepository,
  ProductRepository,
  SettingsRepository,
  StoredFile,
  StoredPlateVersion,
} from '@plastic-barrel/db';
import { FileStorageError } from '@plastic-barrel/db';
import { busyPaths, type PrinterStorage } from './printer-storage.ts';

/** A printer this server may not write to (R1). */
export class PrintWritesOffError extends Error {}

/** A file the manager has no record of, or one that changed since. */
export class FileNotRecordedError extends Error {}

/** A file the printer prints or holds paused now. */
export class FilePrintingError extends Error {}

/** A version without the file it would need on a printer. */
export class VersionFileMissingError extends Error {}
/** The version's file is stored but went bad; uploading it again repairs it. */
export class VersionFileDamagedError extends VersionFileMissingError {}

/** A printer or version the caller named does not exist. */
export class PrinterFileLookupError extends Error {
  readonly what: 'printer' | 'version' | 'upload';

  constructor(what: 'printer' | 'version' | 'upload') {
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

/** Work under one key runs one at a time, in the order it came. */
class Queues<K = string> {
  readonly #tails = new Map<K, Promise<void>>();

  async run<T>(key: K, work: () => Promise<T>): Promise<T> {
    const turn = (this.#tails.get(key) ?? Promise.resolve()).then(work);
    const tail = turn.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, tail);
    try {
      return await turn;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** The printers of a `gcodes` folder that several of them use (M2b spec 3.2). */
export interface SharedFolder {
  owner: { id: string; name: string };
  /** The printers that take their files from the owner. */
  sharers: Array<{ id: string; name: string }>;
}

/** One folder of a printer as the API shows it. */
export interface PrinterFolder {
  dir: string;
  /** Who else uses this folder; null for a printer with a folder of its own. */
  sharedFolder: SharedFolder | null;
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
  runs: PrintRunRepository;
  plates: PlateRepository;
  files: FileStore;
  plateFiles: PlateFileRepository;
  /** Where a one-off file's name and bytes are kept (plain printing 6.1). */
  uploads: Pick<PlateUploadRepository, 'get'>;
  clock: Clock;
  /** Whether this server may write to the printer (R1). */
  writesAllowed: (printerId: string) => Promise<boolean>;
  /** Keeps space free on printers before an upload (M2b spec 3.4); without it nothing is deleted. */
  storage?: Pick<PrinterStorage, 'keepFree' | 'wanted'>;
}

/** How many pictures a folder's card shows. */
const FOLDER_PICTURES = 4;
/** How long a folder's listing answers for its thumbnails. */
const LISTING_MS = 60_000;
/** How many thumbnails a printer sends at the same time. */
const PICTURES_AT_ONCE = 2;

/** Where a file's thumbnail is served; its time makes a new file a new address. */
function thumbnailUrl(printerId: string, file: Pick<GcodeFolderFile, 'path' | 'modifiedAt'>) {
  const path = encodeURIComponent(file.path);
  return `/api/printers/${printerId}/gcode-files/thumbnail?path=${path}&v=${file.modifiedAt.getTime()}`;
}

/** Puts versions' files on printers and remembers what it put where (M2b spec 3.2 and 3.3). */
export class PrinterFileService {
  readonly #deps: PrinterFileDeps;
  readonly #turns: Turns;
  /** One at a time per path of a folder, or two printers of it would send the same file. */
  readonly #paths = new Queues();
  /**
   * One upload at a time per printer: some printers' Moonraker writes every upload to one temporary
   * file, and the second of two at once fails with 500. Waiting here holds no farm turn.
   */
  readonly #uploads = new Queues<PrinterAdapter>();
  /** What each folder held when last read, so the thumbnails of a folder do not read it again. */
  readonly #listings = new Map<string, { at: number; files: GcodeFolderFile[] }>();
  /** A printer serves few thumbnails at a time, so the folder a person opened need not queue. */
  readonly #pictures = new Map<string, Turns>();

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

  /**
   * Puts a one-off upload's file on the printer (plain printing 6.1) under the one-off folder and
   * returns the recorded path. The file carries no marker, and a file already at its name stays: the
   * new one gets a short hash in its name. A copy the printer still lists as the manager left it is
   * reused.
   */
  async ensureUpload(
    printerId: string,
    uploadId: string,
    signal: AbortSignal,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; uploaded: boolean }> {
    await this.#checkWrites(printerId);
    return this.#putUpload(printerId, uploadId, signal, onProgress);
  }

  /**
   * Puts a service file in the printer's `gcodes` root (M2c spec 5.1) and records it with its action.
   * The manager only replaces a file it recorded as this action's and that is still as it left it:
   * any other file at the name stays (`taken`), and a file a job prints now waits (`busy`).
   */
  async putServiceFile(
    printerId: string,
    file: { action: ServiceAction; name: string; bytes: Uint8Array },
  ): Promise<ServicePlacement['kind']> {
    await this.#checkWrites(printerId);
    const adapter = await this.#writer(printerId);
    const { action, name, bytes } = file;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const signal = new AbortController().signal;
    return this.#oneAtATime(printerId, name, () =>
      this.#uploads.run(adapter, () =>
        this.#turns.run(signal, async () => {
          const placement = placeServiceFile({
            name,
            action,
            sha256,
            listing: await this.#listing(adapter, [name]),
            records: await this.#deps.printerFiles.forPrinter(printerId),
            busyPaths: await this.#busyPaths(printerId),
          });
          if (placement.kind !== 'upload') return placement.kind;
          await this.#deps.storage?.keepFree(printerId, adapter, bytes.byteLength);
          const send = () =>
            adapter.uploadGcode?.({
              path: placement.path,
              open: async function* () {
                yield bytes;
              },
              sizeBytes: bytes.byteLength,
              sha256,
              signal,
            }) ??
            Promise.reject(new PrinterUploadError('unavailable', 'This printer takes no files'));
          // A damaged transfer is tried once more, as a plate's file is (M2b spec 3.3).
          let held = await this.#sendAndReadBack(adapter, placement.path, sha256, send);
          if (held.sha256 !== sha256) {
            held = await this.#sendAndReadBack(adapter, placement.path, sha256, send);
          }
          // The record holds what the printer holds, so a file that stayed wrong is replaced later.
          if (held.entry !== null) {
            await this.#record(printerId, {
              path: held.entry.path,
              versionId: null,
              plateId: null,
              sha256: held.sha256 ?? sha256,
              sizeBytes: held.entry.sizeBytes,
              modifiedAt: held.entry.modifiedAt,
              origin: 'uploaded',
              serviceAction: action,
            });
          }
          if (held.sha256 !== sha256) {
            throw new PrinterUploadError('checksum', `The printer holds other bytes for ${name}`);
          }
          return 'upload';
        }),
      ),
    );
  }

  /**
   * Sends a small file, then reads back what the printer holds at its path: a printer that ignores
   * `checksum` may store other bytes and answer that all went well. The entry is null when the path
   * holds nothing; the SHA-256 is the one sent when the printer cannot be read back.
   */
  async #sendAndReadBack(
    adapter: PrinterAdapter,
    path: string,
    sha256: string,
    send: () => Promise<GcodeEntry>,
  ): Promise<{ entry: GcodeEntry | null; sha256: string | null }> {
    try {
      await send();
    } catch (error) {
      if (!(error instanceof PrinterUploadError && error.code === 'checksum')) throw error;
    }
    const entry = (await this.#listing(adapter, [path])).find((e) => e.path === path) ?? null;
    if (entry === null) return { entry, sha256: null };
    if (adapter.downloadGcode === undefined) return { entry, sha256 };
    const hash = createHash('sha256');
    for await (const chunk of await adapter.downloadGcode(path)) hash.update(chunk);
    return { entry, sha256: hash.digest('hex') };
  }

  /**
   * Takes a service file the manager put on the printer off it. A file that changed since (a person
   * put another there) is not the manager's any more: it stays, and the record goes. A file a job
   * prints now stays for later. `removed` also covers a file that was gone already.
   */
  async removeServiceFile(printerId: string, path: string): Promise<'removed' | 'kept' | 'busy'> {
    await this.#checkWrites(printerId);
    const adapter = await this.#writer(printerId);
    return this.#oneAtATime(printerId, path, async () => {
      const records = await this.#deps.printerFiles.forPrinter(printerId);
      const record = records.find((candidate) => candidate.path === path);
      if (record?.serviceAction == null) return 'kept';
      const entry = (await this.#listing(adapter, [path])).find((e) => e.path === path);
      if (entry === undefined || !sameEntry(record, entry)) {
        await this.#deps.printerFiles.forget(printerId, path);
        return entry === undefined ? 'removed' : 'kept';
      }
      if ((await this.#busyPaths(printerId)).has(path)) return 'busy';
      if (adapter.deleteGcode === undefined) {
        throw new PrinterUploadError('unavailable', 'This printer does not delete files');
      }
      await adapter.deleteGcode(path, await this.#deps.printerFiles.paths(printerId));
      await this.#deps.printerFiles.forget(printerId, path);
      return 'removed';
    });
  }

  /**
   * Deletes old files so that the printer's target stays free (M2b spec 3.4), in its upload turn;
   * answers how many went. Nothing happens without a target or where this server may not write.
   */
  async keepFree(printerId: string): Promise<number> {
    const storage = this.#deps.storage;
    if (storage === undefined || !(await storage.wanted(printerId))) return 0;
    if (!(await this.#deps.writesAllowed(printerId))) return 0;
    const adapter = await this.#writer(printerId);
    return this.#uploads.run(adapter, () => storage.keepFree(printerId, adapter, 0));
  }

  /** Records a file imported from the printer as the version's, while it is still that file (R16). */
  async adopt(input: {
    printerId: string;
    path: string;
    versionId: string;
    sha256: string;
  }): Promise<void> {
    const { printerId, path, versionId, sha256 } = input;
    const original = await this.#deps.files.stat(sha256);
    if (this.#deps.adapters(printerId) === null || original === null) return;
    let entry: GcodeEntry | undefined;
    try {
      const listing = await this.#listing(await this.#reader(printerId), [path]);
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

  /**
   * The recorded files of these versions that are still what the manager put there. While the
   * printer answers its folder decides, and a changed file no longer counts as the version; while
   * it does not, the records are all there is.
   */
  async holdings(
    printerId: string,
    versionIds: ReadonlySet<string>,
  ): Promise<Array<{ versionId: string; path: string; adopted: boolean; since: Date }>> {
    const records = (await this.#deps.printerFiles.forPrinter(printerId)).filter(
      (record) => record.versionId !== null && versionIds.has(record.versionId),
    );
    if (records.length === 0) return [];
    const recordedAt = await this.#deps.printerFiles.recordedAt(printerId);
    let listing: GcodeEntry[] | null = null;
    try {
      const paths = records.map((record) => record.path);
      listing = await this.#listing(await this.#reader(printerId), paths);
    } catch (error) {
      if (!(error instanceof PrinterUploadError || error instanceof PrinterFileError)) throw error;
    }
    return records.flatMap(({ versionId, path, ...record }) => {
      const entry = listing?.find((candidate) => candidate.path === path);
      if (versionId === null) return [];
      if (listing !== null && !sameEntry({ versionId, path, ...record }, entry)) return [];
      const since = recordedAt.get(path) ?? record.modifiedAt;
      return [{ versionId, path, adopted: record.origin === 'adopted', since }];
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
    const adapter = await this.#writer(printerId);
    const record = await this.#movable(printerId, adapter, path);
    const { version, plate } = await this.#version(record.versionId);
    const wanted = await this.previewPath(printerId, record.versionId);
    if (wanted === path) return { path };
    return this.#oneAtATime(printerId, wanted, async () => {
      const records = await this.#deps.printerFiles.forPrinter(printerId);
      // The turn may have taken a while, and a printer of the folder may have begun this file.
      const busyPaths = await this.#busyPaths(printerId);
      if (busyPaths.has(path)) throw new FilePrintingError(`${path} is printing`);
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
        busyPaths,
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
    });
  }

  /** Uploads the marked file to the template's path and leaves the file at `path` where it is. */
  async copy(printerId: string, path: string, signal: AbortSignal): Promise<{ path: string }> {
    await this.#checkWrites(printerId);
    const record = await this.#movable(printerId, await this.#writer(printerId), path);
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

  /** `work` on a path of the printer's folder, after any other work on that path there. */
  async #oneAtATime<T>(printerId: string, path: string, work: () => Promise<T>): Promise<T> {
    const [owner] = await this.#deps.printers.folderPrinters(printerId);
    return this.#paths.run(`${owner?.id ?? printerId}/${path}`, work);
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
    if ((await this.#busyPaths(printerId)).has(path)) {
      throw new FilePrintingError(`${path} is printing`);
    }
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
    const adapter = await this.#writer(printerId);
    const upload = async () => {
      const records = (await this.#deps.printerFiles.forPrinter(printerId)).filter(counts);
      const own = records.filter((record) => record.versionId === versionId);
      const placement = placeFile({
        wanted,
        version: { id: versionId, plateId: plate.id, number: version.number, sha256: marked },
        templateHasVersion: templateHasVersion(await this.#template()),
        listing: await this.#listing(adapter, [wanted, ...own.map((record) => record.path)]),
        records,
        busyPaths: await this.#busyPaths(printerId),
      });
      if (placement.kind === 'present') return { path: placement.path, uploaded: false };
      const stored = await this.#deps.files.stat(marked);
      if (stored === null) throw new VersionFileMissingError(`The bytes of ${marked} are gone`);
      const entry = await this.#transfer(
        printerId,
        adapter,
        { stored, sha256: marked, path: placement.path },
        signal,
        onProgress,
      );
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
    };
    return this.#oneAtATime(printerId, wanted, () =>
      this.#uploads.run(adapter, () => this.#turns.run(signal, upload)),
    );
  }

  async #putUpload(
    printerId: string,
    uploadId: string,
    signal: AbortSignal,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; uploaded: boolean }> {
    const upload = await this.#deps.uploads.get(uploadId);
    if (upload === null) throw new PrinterFileLookupError('upload');
    const wanted = await this.uploadPath(printerId, upload.originalName);
    const adapter = await this.#writer(printerId);
    const send = async () => {
      const records = await this.#deps.printerFiles.forPrinter(printerId);
      const own = records.filter((record) => record.uploadId === uploadId);
      const placement = placeOneOffFile({
        wanted,
        upload: { id: uploadId, sha256: upload.sha256 },
        listing: await this.#listing(adapter, [wanted, ...own.map((record) => record.path)]),
        records,
        busyPaths: await this.#busyPaths(printerId),
      });
      if (placement.kind === 'present') return { path: placement.path, uploaded: false };
      const stored = await this.#deps.files.stat(upload.sha256);
      if (stored === null) {
        throw new VersionFileMissingError(`The bytes of ${upload.sha256} are gone`);
      }
      const entry = await this.#transfer(
        printerId,
        adapter,
        { stored, sha256: upload.sha256, path: placement.path },
        signal,
        onProgress,
      );
      await this.#record(printerId, {
        path: entry.path,
        versionId: null,
        plateId: null,
        uploadId,
        sha256: upload.sha256,
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
        origin: 'uploaded',
      });
      return { path: entry.path, uploaded: true };
    };
    return this.#oneAtATime(printerId, wanted, () =>
      this.#uploads.run(adapter, () => this.#turns.run(signal, send)),
    );
  }

  /**
   * Makes room, then sends a stored file to `file.path` and answers the entry the printer reports. A
   * damaged transfer is tried once more (M2b spec 3.3); a stored file that went bad stops it.
   */
  async #transfer(
    printerId: string,
    adapter: PrinterAdapter,
    file: { stored: StoredFile; sha256: string; path: CheckedUploadPath },
    signal: AbortSignal,
    onProgress?: (sentBytes: number, totalBytes: number) => void,
  ): Promise<GcodeEntry> {
    const { stored, sha256, path } = file;
    await this.#deps.storage?.keepFree(printerId, adapter, stored.sizeBytes);
    let damaged: VersionFileDamagedError | null = null;
    const onDamage = (error: FileStorageError) => {
      damaged = new VersionFileDamagedError(error.message);
    };
    const send = () =>
      adapter.uploadGcode?.({
        path,
        open: () => this.#read(stored, onDamage),
        sizeBytes: stored.sizeBytes,
        sha256,
        signal,
        ...(onProgress === undefined
          ? {}
          : { onProgress: (sent: number) => onProgress(sent, stored.sizeBytes) }),
      }) ?? Promise.reject(new PrinterUploadError('unavailable', 'This printer takes no files'));
    return send()
      .catch((error: unknown) => {
        if (error instanceof PrinterUploadError && error.code === 'checksum') return send();
        throw error;
      })
      .catch((error: unknown) => {
        // The adapter sees only a broken body; the reason is known here.
        throw damaged ?? error;
      });
  }

  /** One folder of the printer's files, with the plate version the manager knows each as. */
  async folder(printerId: string, dir: string): Promise<PrinterFolder> {
    const adapter = await this.#reader(printerId);
    if (adapter.gcodeFolder === undefined) {
      throw new PrinterFileError('unavailable', 'This printer keeps no files');
    }
    const [listed, records, prefix, misplaced, sharedFolder] = await Promise.all([
      this.#list(printerId, adapter, dir),
      this.#deps.printerFiles.forPrinter(printerId),
      this.#managedPrefix(printerId),
      this.misplaced(printerId),
      this.sharedFolder(printerId),
    ]);
    const wanted = new Map(misplaced.map((file) => [file.path, file.wanted]));
    const byPath = new Map(records.map((record) => [record.path, record]));
    // The manager's service files are no one's print (M2c spec 5.1): a list to print from leaves them out.
    const service = new Set(
      records.flatMap((record) => (record.serviceAction == null ? [] : [record.path])),
    );
    const managed = (folder: string) =>
      prefix !== '' && (folder === prefix || folder.startsWith(`${prefix}/`));
    const files = await Promise.all(
      listed.files
        .filter((file) => !service.has(file.path))
        .map(async (file) => {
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
            thumbnailUrl: thumbnailPath === null ? null : thumbnailUrl(printerId, file),
          };
        }),
    );
    return {
      dir,
      sharedFolder,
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
    const adapter = await this.#reader(printerId);
    const dir = folderOf(path);
    const known = this.#recent(printerId, dir)?.find((candidate) => candidate.path === path);
    const file =
      known ?? (await this.#list(printerId, adapter, dir)).files.find((f) => f.path === path);
    const thumbnailPath = file?.thumbnailPath ?? null;
    if (thumbnailPath === null) return null;
    return {
      bytes: await this.#turnsOfPictures(printerId).run(new AbortController().signal, () =>
        this.download(printerId, thumbnailPath),
      ),
      mediaType: /\.jpe?g$/i.test(thumbnailPath) ? 'image/jpeg' : 'image/png',
    };
  }

  /** The thumbnails a folder's card shows, of its newest files, from one read of the folder. */
  async folderPictures(printerId: string, dir: string): Promise<string[]> {
    const adapter = await this.#reader(printerId);
    const files = this.#recent(printerId, dir) ?? (await this.#list(printerId, adapter, dir)).files;
    return files
      .filter((file) => file.thumbnailPath !== null)
      .toSorted((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime())
      .slice(0, FOLDER_PICTURES)
      .map((file) => thumbnailUrl(printerId, file));
  }

  async #list(
    printerId: string,
    adapter: { gcodeFolder?: PrinterAdapter['gcodeFolder'] },
    dir: string,
  ): Promise<{ folders: string[]; files: GcodeFolderFile[] }> {
    if (adapter.gcodeFolder === undefined) {
      throw new PrinterFileError('unavailable', 'This printer keeps no files');
    }
    const listed = await adapter.gcodeFolder(dir);
    const at = this.#deps.clock.now().getTime();
    this.#listings.set(`${printerId}\0${dir}`, { at, files: listed.files });
    return listed;
  }

  /** The files of a folder as read a moment ago; undefined when that was too long ago. */
  #recent(printerId: string, dir: string): GcodeFolderFile[] | undefined {
    const listing = this.#listings.get(`${printerId}\0${dir}`);
    const fresh =
      listing !== undefined && this.#deps.clock.now().getTime() - listing.at < LISTING_MS;
    return fresh ? listing.files : undefined;
  }

  #turnsOfPictures(printerId: string): Turns {
    const turns = this.#pictures.get(printerId) ?? new Turns(async () => PICTURES_AT_ONCE);
    this.#pictures.set(printerId, turns);
    return turns;
  }

  /** Streams a file off the printer; a read, so `writesAllowed` does not apply. */
  async download(printerId: string, path: string): Promise<AsyncIterable<Uint8Array>> {
    const adapter = await this.#reader(printerId);
    if (adapter.downloadGcode === undefined) {
      throw new PrinterFileError('unavailable', 'This printer keeps no files');
    }
    return adapter.downloadGcode(path);
  }

  /** The size of a file on the printer; null while it does not say. */
  async sizeOf(printerId: string, path: string): Promise<number | null> {
    const listing = await this.#listing(await this.#reader(printerId), [path]);
    return listing.find((entry) => entry.path === path)?.sizeBytes ?? null;
  }

  /** Who shares the printer's folder; null for a printer with a folder of its own. */
  async sharedFolder(printerId: string): Promise<SharedFolder | null> {
    const [owner, ...sharers] = await this.#deps.printers.folderPrinters(printerId);
    return owner === undefined || sharers.length === 0 ? null : { owner, sharers };
  }

  /** The path the template and the folder owner's prefix and names give a version, with `.gcode`. */
  async previewPath(printerId: string, versionId: string): Promise<string> {
    const { version, plate } = await this.#version(versionId);
    return versionPath(this.#deps, plate, version, await this.#pathSettings(printerId));
  }

  /** The path a one-off file of this name gets on the printer, with the folder owner's prefix and names. */
  async uploadPath(printerId: string, fileName: string): Promise<string> {
    const { oneOffFolderName } = effectiveSettings(await this.#deps.settings.farm(), {});
    const { prefix, utf8 } = await this.#pathSettings(printerId);
    return oneOffPath(prefix, oneOffFolderName, fileName, utf8);
  }

  async #pathSettings(printerId: string): Promise<{ prefix: string; utf8: boolean }> {
    const [owner] = await this.#deps.printers.folderPrinters(printerId);
    const printer = owner === undefined ? null : await this.#deps.printers.get(owner.id);
    if (printer === null) throw new PrinterFileLookupError('printer');
    const overrides = await this.#deps.settings.printerOverrides([printer]);
    const resolved = resolvePrinterSettings(
      await this.#deps.settings.farm(),
      overrides.get(printer.id) ?? NO_OVERRIDES,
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

  /**
   * The printer's own way to its folder; while it does not answer, that of another printer of the
   * folder that does and that `allowed` lets through.
   */
  async #through(
    printerId: string,
    allowed: (printerId: string) => Promise<boolean>,
  ): Promise<PrinterAdapter> {
    const answers = (id: string) => this.#deps.farm.view(id)?.snapshot.connection === 'online';
    if (answers(printerId)) return this.#adapter(printerId);
    for (const { id } of await this.#deps.printers.folderPrinters(printerId)) {
      const adapter = this.#deps.adapters(id);
      if (adapter !== null && answers(id) && (await allowed(id))) return adapter;
    }
    return this.#adapter(printerId);
  }

  #reader(printerId: string): Promise<PrinterAdapter> {
    return this.#through(printerId, async () => true);
  }

  #writer(printerId: string): Promise<PrinterAdapter> {
    return this.#through(printerId, this.#deps.writesAllowed);
  }

  /** The folders of these paths, each read once. */
  async #listing(adapter: PrinterAdapter, paths: string[]): Promise<GcodeEntry[]> {
    const folders = [...new Set(paths.map(folderOf))];
    const listed = await Promise.all(
      folders.map((folder) => adapter.gcodeDirectory?.(folder) ?? Promise.resolve([])),
    );
    return listed.flat();
  }

  /** What the printers of this printer's folder print or hold paused, or are starting to print. */
  #busyPaths(printerId: string): Promise<Set<string>> {
    return busyPaths(this.#deps, printerId);
  }

  async *#read(
    file: StoredFile,
    onDamage: (error: FileStorageError) => void,
  ): AsyncIterable<Uint8Array> {
    try {
      yield* await this.#deps.files.open(file);
    } catch (error) {
      if (error instanceof FileStorageError && error.code === 'file_damaged') onDamage(error);
      throw error;
    }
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
