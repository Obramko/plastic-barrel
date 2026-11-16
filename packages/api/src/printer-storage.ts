import {
  type Clock,
  type FarmRuntime,
  keepFreeBytes,
  NO_OVERRIDES,
  type PrinterAdapter,
  PrinterUploadError,
  pickDeletions,
  type ReservationStore,
  resolvePrinterSettings,
} from '@plastic-barrel/core';
import type {
  PrinterFileRepository,
  PrinterLogRepository,
  PrinterRepository,
  PrintRunRepository,
  SettingsRepository,
} from '@plastic-barrel/db';

export interface PrinterStorageDeps {
  farm: FarmRuntime;
  settings: SettingsRepository;
  printers: PrinterRepository;
  printerFiles: PrinterFileRepository;
  runs: PrintRunRepository;
  reservations: Pick<ReservationStore, 'list'>;
  printerLog: PrinterLogRepository;
  clock: Clock;
  /** The versions of the plates queued for these printers now: what the scheduler could give them. */
  queuedVersions: (printerIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** A round that went wrong; it never reaches the upload that asked for room. */
  onError: (error: unknown, printerId: string) => void;
}

/** The files a printer of the folder prints or holds paused, or has an open run on. */
export async function busyPaths(
  deps: Pick<PrinterStorageDeps, 'farm' | 'printers' | 'runs'>,
  printerId: string,
): Promise<Set<string>> {
  const busy = new Set<string>();
  for (const { id } of await deps.printers.folderPrinters(printerId)) {
    const job = deps.farm.view(id)?.snapshot.job;
    if ((job?.state === 'printing' || job?.state === 'paused') && job.filename !== null) {
      busy.add(job.filename);
    }
    const run = await deps.runs.open(id);
    if (run?.path != null) busy.add(run.path);
  }
  return busy;
}

/**
 * Deletes old files from a printer so that the space its settings ask for stays free (M2b spec 3.4).
 * The caller holds the printer's upload turn, so no upload runs meanwhile.
 */
export class PrinterStorage {
  readonly #deps: PrinterStorageDeps;

  constructor(deps: PrinterStorageDeps) {
    this.#deps = deps;
  }

  /**
   * Makes room for `incomingBytes` and the target together on the printer's folder, through
   * `adapter`; answers how many files went. Never throws: a failure goes to `onError`.
   */
  async keepFree(
    printerId: string,
    adapter: PrinterAdapter,
    incomingBytes: number,
  ): Promise<number> {
    try {
      return await this.#keepFree(printerId, adapter, incomingBytes);
    } catch (error) {
      this.#deps.onError(error, printerId);
      return 0;
    }
  }

  /** Whether the printer's folder has a target at all, so a sweep can pass it by without asking it. */
  async wanted(printerId: string): Promise<boolean> {
    const keep = await this.#settings(printerId);
    return keep.mib > 0 || keep.pct > 0;
  }

  async #keepFree(printerId: string, adapter: PrinterAdapter, incomingBytes: number) {
    const deps = this.#deps;
    const keep = await this.#settings(printerId);
    if ((keep.mib === 0 && keep.pct === 0) || adapter.gcodeStorage === undefined) return 0;
    if (adapter.cleanUpGcode === undefined) return 0;
    const storage = await adapter.gcodeStorage();
    if (storage.disk === null) return 0;
    const folder = (await deps.printers.folderPrinters(printerId)).map(({ id }) => id);
    const folderIds = folder.length === 0 ? [printerId] : folder;
    const reservations = await deps.reservations.list();
    const protectedVersionIds = new Set<string>(await deps.queuedVersions(folderIds));
    for (const reservation of reservations) {
      if (folderIds.includes(reservation.printerId)) protectedVersionIds.add(reservation.versionId);
    }
    const freeBefore = storage.disk.freeBytes;
    const picked = pickDeletions({
      freeBytes: freeBefore,
      targetBytes: keepFreeBytes(keep, storage.disk.totalBytes),
      incomingBytes,
      files: storage.files,
      records: await deps.printerFiles.forPrinter(printerId),
      recordedAt: await deps.printerFiles.recordedAt(printerId),
      busyPaths: await busyPaths(deps, printerId),
      protectedVersionIds,
      protectedUploadIds: await deps.runs.openUploadIds(folderIds),
      lastStarts: await deps.runs.lastStarts(folderIds),
      deleteOthers: keep.deleteOthers,
      now: deps.clock.now(),
    });
    let deleted = 0;
    for (const file of picked) {
      try {
        await adapter.cleanUpGcode(file.path);
      } catch (error) {
        // A file the printer took up meanwhile stays; the next one may still go.
        if (error instanceof PrinterUploadError && error.code === 'in_use') continue;
        throw error;
      }
      deleted += 1;
      await deps.printerFiles.forget(printerId, file.path);
      await deps.printerLog.addEvent(
        printerId,
        { condition: 'file_deleted', subject: file.path, message: file.whose, value: freeBefore },
        deps.clock.now(),
      );
    }
    return deleted;
  }

  /** The folder owner's target and checkbox, as for its path prefix (M2b spec 3.2). */
  async #settings(printerId: string): Promise<{ mib: number; pct: number; deleteOthers: boolean }> {
    const [owner] = await this.#deps.printers.folderPrinters(printerId);
    const printer = await this.#deps.printers.get(owner?.id ?? printerId);
    if (printer === null) return { mib: 0, pct: 0, deleteOthers: false };
    const overrides = await this.#deps.settings.printerOverrides([printer]);
    const resolved = resolvePrinterSettings(
      await this.#deps.settings.farm(),
      overrides.get(printer.id) ?? NO_OVERRIDES,
    );
    return {
      mib: resolved.printerKeepFreeMiB.value,
      pct: resolved.printerKeepFreePct.value,
      deleteOthers: resolved.printerDeleteOthersFiles.value === 'on',
    };
  }
}

/**
 * One look at every printer folder (M2b spec 3.4): each printer that owns its folder and answers is
 * asked to keep its target free, one after another. A printer that shares another's folder is covered
 * by the owner.
 */
export async function sweepPrinterStorage(deps: {
  printers: Pick<PrinterRepository, 'list'>;
  farm: Pick<FarmRuntime, 'view'>;
  files: { keepFree(printerId: string): Promise<number> };
  onError: (error: unknown, printerId: string) => void;
}): Promise<void> {
  for (const printer of await deps.printers.list()) {
    if (printer.filesFromPrinterId !== null) continue;
    if (deps.farm.view(printer.id)?.snapshot.connection !== 'online') continue;
    try {
      await deps.files.keepFree(printer.id);
    } catch (error) {
      deps.onError(error, printer.id);
    }
  }
}
