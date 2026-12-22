import {
  type ClearOutcome,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type Language,
  type OnOff,
  PlateInUseError,
  PrinterUploadError,
  type PrinterView,
  resolveSettings,
  type Scheduler,
  SERVICE_ACTIONS,
  type ServiceAction,
  type SettingContext,
  type SettingKey,
  type SpoolRefusal,
  serviceFileCommands,
  serviceFileName,
  serviceThumbnailLabel,
  viewOnActiveTool,
} from '@plastic-barrel/core';
import type {
  PrinterFileRepository,
  PrinterModelRepository,
  PrinterRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import { ClearError, type PlateClearing } from './clearing.ts';
import type { PrinterFileService } from './printer-files.ts';
import {
  drawThumbnail,
  encodeThumbnail,
  parseThumbnailList,
  thumbnailBlock,
} from './service-thumbnails.ts';
import type { SettingsService } from './settings.ts';

const TAP = 'service-files';
const TAP_REFUSED = 'service-files-refused';

/** How long a file that a job holds waits before it is put or taken off again. */
const IN_USE_RETRY_MS = 5_000;
/**
 * How often the files on every online printer are checked against the records, so a file a person
 * deleted or one that came out damaged is put back without waiting for the printer to reconnect.
 */
const CHECK_MS = 10 * 60_000;

/** The switch of each service file. */
const SWITCHES = {
  cleared: 'serviceFileCleared',
  cleared_all_rejected: 'serviceFileAllRejected',
  cleared_some_rejected: 'serviceFileSomeRejected',
  cleared_repeat: 'serviceFileRepeat',
  spool_replaced: 'serviceFileSpoolReplaced',
  repair: 'serviceFileRepair',
  repair_all_rejected: 'serviceFileRepairAllRejected',
} as const satisfies Record<ServiceAction, SettingKey>;

/** What each clearing action tells the plate (M2c spec 5.1). */
const OUTCOMES: Record<
  Exclude<ServiceAction, 'spool_replaced' | 'repair' | 'repair_all_rejected'>,
  ClearOutcome
> = {
  cleared: 'good',
  cleared_all_rejected: 'all_rejected',
  cleared_some_rejected: 'some_rejected',
  cleared_repeat: 'repeat',
};

/** What a printer holds, as far as the farm was told; null when nobody said. */
function loadedOn(printer: PrinterView): string | null {
  const view = viewOnActiveTool(printer);
  if (view.untracked != null) return 'untracked';
  if (view.empty?.by === 'by_hand') return 'empty';
  if (view.spool === null) return null;
  const { source, id, material, colour } = view.spool;
  return JSON.stringify([source, id, material, colour]);
}

export interface ServiceActionsDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  clearing: Pick<PlateClearing, 'clear'>;
  settings: Pick<SettingsService, 'farm'>;
  onHookError: (error: unknown, tap: string) => void;
  /** Notes in the server's log that a spool replaced was refused. */
  onRefused: (printerId: string, reason: string) => void;
}

/**
 * Acts on what a service file or a macro tells the manager (M2c spec 5.1 and 5.2): a plate cleared
 * with an outcome, a spool replaced, or the printer put out of service. All come as the hook
 * `serviceAction`, and a file and a macro act the same way. Nobody is behind them (`by` is null), and nobody carries a token: the plate cleared
 * is the one that waits now, so a second clear of the same plate in the same second finds nothing
 * waiting and does nothing (main design {4.2.9}).
 */
export class ServiceActions {
  readonly #deps: ServiceActionsDeps;
  /** Acts on one printer at a time, in the order the actions came. */
  readonly #chains = new Map<string, Promise<void>>();
  /** What the printers held when a spool replaced was refused, until they hold something else. */
  readonly #refusedOver = new Map<string, string | null>();
  #stopped = false;

  constructor(deps: ServiceActionsDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#deps.hooks.serviceAction.tapPromise(TAP, async ({ printerId, action, by }) => {
      const tail = this.#chains.get(printerId) ?? Promise.resolve();
      const next = tail
        .then(() => (this.#stopped ? undefined : this.act(printerId, action, by)))
        .catch((error: unknown) => this.#deps.onHookError(error, TAP));
      this.#chains.set(printerId, next);
      await next;
    });
    this.#deps.hooks.spoolReplaced.tapPromise(TAP, ({ printerId }) => this.#settled(printerId));
    // A spool put on in Spoolman or on the printer, and filament entered by hand.
    this.#deps.hooks.printerUpdated.tapPromise(TAP_REFUSED, async (view) => {
      const before = this.#refusedOver.get(view.id);
      if (before === undefined) return;
      const now = loadedOn(view);
      if (now !== null && now !== before) await this.#settled(view.id);
    });
  }

  /** The farm knows what is on the printer: a refused spool replaced needs nobody any more. */
  async #settled(printerId: string): Promise<void> {
    this.#refusedOver.delete(printerId);
    await this.#deps.farm.closeAbout('spool_replaced_refused', printerId, 'spool_replaced');
  }

  /**
   * Tells the people at the farm that a spool replaced was not recorded, once for each reason: the
   * person at the printer thinks it was. A printer whose filament the farm does not track on
   * purpose has nothing to record, so nobody is told.
   */
  async #refused(printerId: string, reason: SpoolRefusal, by: string | null): Promise<void> {
    const { farm, onRefused } = this.#deps;
    onRefused(printerId, reason);
    const view = farm.view(printerId);
    if (view === null || (viewOnActiveTool(view).untracked ?? null) !== null) return;
    this.#refusedOver.set(printerId, loadedOn(view));
    await farm.closeAbout(
      'spool_replaced_refused',
      printerId,
      'reminded_again',
      (open) => open.reason !== reason,
    );
    await farm.announceOnce(
      'spool_replaced_refused',
      { id: printerId, name: view.name },
      reason,
      { recipientIds: null, toGroupChats: true },
      by,
    );
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all(this.#chains.values());
  }

  /**
   * Does what the action says on the printer. A clear with nothing waiting does nothing. A printer
   * that waits for "Checked" is cleared and keeps its check; a clearing hold records the clear
   * like any other (main design {4.2.15}), as the farm does.
   */
  async act(printerId: string, action: ServiceAction, by: string | null): Promise<void> {
    const { farm, runs, clearing, settings } = this.#deps;
    if (farm.view(printerId) === null) return;
    if (action === 'spool_replaced') {
      const { fullSpoolG } = effectiveSettings(await settings.farm(), {});
      const replaced = await farm.replaceSpool(printerId, fullSpoolG, {
        userId: by,
        via: 'printer',
      });
      if (replaced !== null && !replaced.ok) await this.#refused(printerId, replaced.reason, by);
      return;
    }
    if (action === 'repair') {
      // As the mode button in the app does. The plate is not touched: a plate waiting for a clear
      // keeps waiting, and the way back is the app's too (Auto or Manual).
      await farm.setMode(printerId, 'out_of_service', { userId: by, name: null, via: 'printer' });
      return;
    }
    const repairing = action === 'repair_all_rejected';
    if (farm.view(printerId)?.state !== 'awaiting_clear') {
      // With nothing waiting, "Repair, all rejected" does what "Repair" does (clear-to-repair 6.5).
      if (repairing) {
        await farm.setMode(printerId, 'out_of_service', { userId: by, name: null, via: 'printer' });
      }
      return;
    }
    // A plate waiting with no run clears without one.
    const waiting = await runs.waitingRun(printerId);
    const outcome: ClearOutcome = repairing ? 'repair_all_rejected' : OUTCOMES[action];
    try {
      await clearing.clear(
        [
          {
            printerId,
            outcome,
            ...(waiting === null ? {} : { runId: waiting.id }),
            ...(repairing ? { repair: { name: null, reasons: [], note: null } } : {}),
          },
        ],
        by,
        'printer',
      );
    } catch (error) {
      // Someone cleared the plate first, or a print began on it: nothing is left to clear.
      if (error instanceof PlateInUseError) return;
      if (error instanceof ClearError && error.code === 'stale_clear') return;
      throw error;
    }
  }
}

export interface ServiceFilesDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  printers: PrinterRepository;
  printerFiles: PrinterFileRepository;
  models: PrinterModelRepository;
  settings: SettingsService;
  files: Pick<PrinterFileService, 'putServiceFile' | 'removeServiceFile'>;
  /** Tries again later with a file a job of it holds; the real timers by default. */
  schedule: Scheduler;
  onError: (error: unknown, printerId: string) => void;
}

/** What a printer's service files are meant to be. */
interface Wanted {
  actions: ServiceAction[];
  language: Language;
  /** Whether the printer takes UTF-8 in file names; off transliterates the names. */
  utf8: boolean;
  thumbnails: string;
  style: 'coloured' | 'dark';
}

/** How a drawn file is kept, so many printers with the same settings draw it once. */
const cacheKey = (action: ServiceAction, wanted: Wanted) =>
  [action, wanted.language, wanted.thumbnails, wanted.style].join('\0');

/**
 * Keeps the service files on the printers (M2c spec 5.1 and 5.3): the files of the switches that
 * are on lie in the root of the printer's `gcodes`, named in the farm's language (transliterated
 * for a printer without UTF-8 in file names) and holding the thumbnails the settings ask for; the
 * manager's own files of the switches that are off are taken off. A file the manager did not put there is never touched. It knows its files by `printer_files`
 * and tells the farm their paths, so a job of one is no print (R9).
 */
export class ServiceFiles {
  readonly #deps: ServiceFilesDeps;
  /** The service files of each printer, by path; the farm asks for them at once, so they stay here. */
  readonly #paths = new Map<string, ReadonlyMap<string, ServiceAction>>();
  /** The paths of each printer that hold a file the manager recorded as a print's, not as a service file. */
  readonly #own = new Map<string, ReadonlySet<string>>();
  /** What was put on each printer last, so a change of settings that changes nothing there costs nothing. */
  readonly #applied = new Map<string, string>();
  readonly #online = new Map<string, boolean>();
  readonly #chains = new Map<string, Promise<void>>();
  readonly #drawn = new Map<string, Promise<Uint8Array>>();
  readonly #stops: Array<() => void> = [];
  readonly #retries = new Map<string, () => void>();
  #stopCheck: (() => void) | null = null;
  #stopped = false;

  constructor(deps: ServiceFilesDeps) {
    this.#deps = deps;
  }

  /** The service files recorded on a printer, by path, as the farm asks for them. */
  paths(printerId: string): ReadonlyMap<string, ServiceAction> {
    return this.#paths.get(printerId) ?? new Map();
  }

  /**
   * Whether a person's own file lies at this path of the printer: a file the manager recorded as a
   * plate's. A name like a service file's is no service job then.
   */
  ownFile(printerId: string, path: string): boolean {
    return this.#own.get(printerId)?.has(path) ?? false;
  }

  /**
   * Reads the records, tells the farm which files are service files, and puts the files on every
   * printer that is online. It then follows the printers coming online and the settings changing,
   * and checks every online printer's files every `CHECK_MS`.
   */
  async start(): Promise<void> {
    const { farm, hooks, settings } = this.#deps;
    for (const view of farm.views()) await this.#remember(view.id);
    farm.setServicePaths(
      (printerId) => this.paths(printerId),
      (printerId, path) => this.ownFile(printerId, path),
    );
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      const online = view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
      const was = this.#online.get(view.id) ?? false;
      this.#online.set(view.id, online);
      if (online && !was) void this.#queue(view.id, () => this.#sync(view.id, true));
    });
    // A change of any setting may reach any printer; a printer whose files would not change is let be.
    this.#stops.push(
      settings.onChange(() => this.#syncAll()),
      settings.onOverridesChange(() => this.#syncAll()),
    );
    for (const view of farm.views()) this.#online.set(view.id, isOnline(view));
    this.#syncAll(true);
    this.#checkLater();
  }

  /** A forced sync of every online printer every `CHECK_MS`: it reads each root and puts back what is missing or wrong. */
  #checkLater(): void {
    if (this.#stopped) return;
    this.#stopCheck = this.#deps.schedule.after(CHECK_MS, () => {
      this.#syncAll(true);
      this.#checkLater();
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#stopCheck?.();
    for (const stop of this.#stops) stop();
    for (const cancel of this.#retries.values()) cancel();
    this.#retries.clear();
    await Promise.all(this.#chains.values());
  }

  /**
   * Brings the printer's service files to what the settings say: puts the files that are on,
   * takes the manager's own files that are off, and puts a file again when its name or its
   * thumbnails changed. Nothing happens to a printer that is offline; the next time it comes online it is done.
   */
  sync(printerId: string): Promise<void> {
    return this.#queue(printerId, () => this.#sync(printerId, true));
  }

  #syncAll(force = false): void {
    for (const view of this.#deps.farm.views()) {
      if (!isOnline(view)) continue;
      void this.#queue(view.id, () => this.#sync(view.id, force));
    }
  }

  #queue(printerId: string, work: () => Promise<void>): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const tail = this.#chains.get(printerId) ?? Promise.resolve();
    const next = tail.then(work).catch((error: unknown) => {
      this.#applied.delete(printerId);
      this.#deps.onError(error, printerId);
    });
    this.#chains.set(printerId, next);
    return next;
  }

  /** The printers of the folder the printer uses, the owner first, as the farm knows them. */
  async #folder(printerId: string): Promise<string[]> {
    const members = await this.#deps.printers.folderPrinters(printerId);
    return members.length === 0 ? [printerId] : members.map((member) => member.id);
  }

  /**
   * Reads the printer's records into the paths the farm asks for. Printers that share a gcodes
   * folder share its service files, so every printer of the folder gets the same map: a tap on a
   * file clears the plate of whichever printer runs it, even one whose own switch for that file is
   * off (the file is there because another printer of the folder wants it).
   */
  async #remember(printerId: string): Promise<void> {
    const records = await this.#deps.printerFiles.forPrinter(printerId);
    const paths = new Map(
      records.flatMap((record) =>
        record.serviceAction == null ? [] : [[record.path, record.serviceAction] as const],
      ),
    );
    const own = new Set(
      records.flatMap((record) => (record.serviceAction == null ? [record.path] : [])),
    );
    for (const id of await this.#folder(printerId)) {
      this.#paths.set(id, paths);
      this.#own.set(id, own);
    }
  }

  /** Counts a file as a service file from now on; the records decide later whether it stays one. */
  #expect(folder: string[], path: string, action: ServiceAction): void {
    for (const id of folder) {
      this.#paths.set(id, new Map([...this.paths(id), [path, action]]));
    }
  }

  async #wanted(printerId: string): Promise<Wanted> {
    const { farm, models, settings } = this.#deps;
    const context: SettingContext = { printer: printerId };
    const profileId = farm.view(printerId)?.profileId ?? null;
    if (profileId !== null) {
      context.profile = profileId;
      const profile = (await models.listProfiles()).find((candidate) => candidate.id === profileId);
      if (profile !== undefined) context.model = profile.modelId;
    }
    const values = await settings.valuesFor(context);
    const keys = [
      ...Object.values(SWITCHES),
      'printerFileNamesUtf8',
      'serviceThumbnails',
      'serviceThumbnailStyle',
    ] as const;
    const resolved = resolveSettings(keys, values, context);
    const get = (key: (typeof keys)[number]) => resolved[key].value;
    return {
      actions: SERVICE_ACTIONS.filter((action) => (get(SWITCHES[action]) as OnOff) === 'on'),
      language: effectiveSettings(await settings.farm(), {}).language,
      utf8: (get('printerFileNamesUtf8') as OnOff) === 'on',
      thumbnails: get('serviceThumbnails') as string,
      style: get('serviceThumbnailStyle') as 'coloured' | 'dark',
    };
  }

  async #sync(printerId: string, force: boolean): Promise<void> {
    const { farm, files, printerFiles } = this.#deps;
    const view = farm.view(printerId);
    if (view === null || !isOnline(view)) return;
    // The folder's owner leads: the sizes, the style and UTF-8 in the names are its, as the paths of
    // prints follow the owner's; a file stays while any printer of the folder wants it.
    const folder = await this.#folder(printerId);
    const wanted = await this.#wanted(folder[0] ?? printerId);
    const actions = new Set(wanted.actions);
    for (const id of folder.slice(1)) {
      for (const action of (await this.#wanted(id)).actions) actions.add(action);
    }
    wanted.actions = SERVICE_ACTIONS.filter((action) => actions.has(action));
    const signature = JSON.stringify(wanted);
    if (!force && this.#applied.get(printerId) === signature) return;

    const records = (await printerFiles.forPrinter(printerId)).filter(
      (record) => record.serviceAction != null,
    );
    // Away from this printer's own turn, a failure on one file must not hold the others back.
    let failure: unknown = null;
    let held = false;
    for (const action of SERVICE_ACTIONS) {
      const name = serviceFileName(action, wanted.language, wanted.utf8);
      try {
        for (const record of records) {
          if (record.serviceAction !== action) continue;
          if (wanted.actions.includes(action) && record.path === name) continue;
          // Off, or under the name of another language or of UTF-8 switched. A file a job prints now waits.
          if ((await files.removeServiceFile(printerId, record.path)) === 'busy') held = true;
        }
        if (wanted.actions.includes(action)) {
          // Known before it is there, so no job of the new file can pass for a print.
          this.#expect(folder, name, action);
          const placed = await files.putServiceFile(printerId, {
            action,
            name,
            bytes: await this.#bytes(action, wanted),
          });
          // A file a job prints now is put again later, like one a job holds on the printer.
          if (placed === 'busy') held = true;
        }
      } catch (error) {
        // A job of the file holds it for a second; that is no failure, it is tried again soon.
        if (error instanceof PrinterUploadError && error.code === 'in_use') held = true;
        else failure ??= error;
      }
      // At once, so a file that is there is known as a service file before anyone can tap it.
      await this.#remember(printerId);
    }
    if (failure !== null) throw failure;
    if (held) this.#retryLater(printerId);
    else this.#applied.set(printerId, signature);
  }

  #retryLater(printerId: string): void {
    this.#retries.get(printerId)?.();
    const cancel = this.#deps.schedule.after(IN_USE_RETRY_MS, () => {
      this.#retries.delete(printerId);
      void this.#queue(printerId, () => this.#sync(printerId, true));
    });
    this.#retries.set(printerId, cancel);
  }

  #bytes(action: ServiceAction, wanted: Wanted): Promise<Uint8Array> {
    const key = cacheKey(action, wanted);
    let drawn = this.#drawn.get(key);
    if (drawn === undefined) {
      drawn = serviceFileBytes(action, wanted);
      this.#drawn.set(key, drawn);
      drawn.catch(() => this.#drawn.delete(key));
    }
    return drawn;
  }
}

function isOnline(view: PrinterView): boolean {
  return view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
}

/**
 * The file of a service action (M2c ruling R9): the thumbnails in the sizes and formats the
 * settings list, a comment saying what the file is, and `G4 P1000`.
 */
async function serviceFileBytes(action: ServiceAction, wanted: Wanted): Promise<Uint8Array> {
  const label = serviceThumbnailLabel(action, wanted.language);
  const pictures = [];
  for (const { width, height, format } of parseThumbnailList(wanted.thumbnails)) {
    const png = await drawThumbnail({ action, width, height, style: wanted.style, label });
    pictures.push({ width, height, ...encodeThumbnail(png, format) });
  }
  return new TextEncoder().encode(thumbnailBlock(pictures) + serviceFileCommands(action));
}
