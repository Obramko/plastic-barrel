import {
  type Clock,
  callSafely,
  currentVersion,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  PrinterFileError,
  PrinterUploadError,
  type Scheduler,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  DistributionRepository,
  DistributionTarget,
  FileStore,
  PlateFileRepository,
  PlateRepository,
  PlateWithVersions,
  PrinterModelRepository,
  PrinterRepository,
  PrintRunRepository,
  SendableTarget,
  SettingsRepository,
  StoredDistribution,
  StoredPlateVersion,
} from '@plastic-barrel/db';
import type { PrinterFileService } from './printer-files.ts';
import { VersionFileDamagedError, VersionFileMissingError } from './printer-files.ts';
import { printedProfiles } from './start-checks.ts';

const TAP = 'distributions';
/** How long a broken upload waits for its second try (M2b spec 3.3). */
const RETRY_MS = 60_000;

export type DistributeRefusal =
  | 'plate_not_found'
  | 'no_marked_file'
  | 'wrong_profile'
  | 'no_space'
  | 'printer_not_found';

/** A distribution that cannot start; the code says why. */
export class DistributeRefused extends Error {
  readonly code: DistributeRefusal;

  constructor(code: DistributeRefusal, message: string) {
    super(message);
    this.name = 'DistributeRefused';
    this.code = code;
  }
}

/** What keeps a waiting folder from its file: a turn, the end of a print or the way back online. */
export type WaitingFor = 'turn' | 'print_end' | 'online';

export interface DistributionTargetView {
  printerId: string;
  state: DistributionTarget['state'];
  /** For a `waiting` target; null otherwise. */
  waitingFor: WaitingFor | null;
  sentBytes: number;
  totalBytes: number;
  retryAt: Date | null;
  problem: string | null;
}

/** Which printers of a plate's profile hold which version, and what goes out now (M2b spec 3.3). */
export interface PrintersWithFiles {
  /** The current version, while it has a file for printers; null otherwise. */
  current: { versionId: string; number: number; sizeBytes: number } | null;
  printers: Array<{
    id: string;
    name: string;
    /** The printer whose folder this one uses, itself when it has its own. */
    folderOwnerId: string;
    holds: Array<{
      versionId: string;
      number: number;
      path: string;
      adopted: boolean;
      since: Date;
    }>;
    /** Free space on its host as last reported; null when it never said. */
    freeBytes: number | null;
  }>;
  /** What a person still has something to see of; null when nothing is left to do. */
  distribution: {
    id: string;
    versionId: string;
    startedBy: string | null;
    startedAt: Date;
    targets: DistributionTargetView[];
  } | null;
}

export interface DistributionDeps {
  distributions: DistributionRepository;
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  printers: PrinterRepository;
  models: Pick<PrinterModelRepository, 'listProfiles'>;
  runs: PrintRunRepository;
  files: FileStore;
  settings: SettingsRepository;
  accounts: AccountRepository;
  farm: FarmRuntime;
  hooks: FarmHooks;
  clock: Clock;
  schedule: Scheduler;
  printerFiles: PrinterFileService;
  onHookError: (error: unknown, tap: string) => void;
}

interface Sending {
  controller: AbortController;
  plateId: string;
  /** The printer the file goes through. */
  through: string;
  sentBytes: number;
  totalBytes: number;
}

/**
 * The version that goes to printers: the plate's current one, else its newest while none can print
 * yet (plate current version spec 4.4).
 */
function sendable(plate: PlateWithVersions): StoredPlateVersion | undefined {
  return currentVersion(plate, plate.versions) ?? plate.versions.at(-1);
}

const keyOf = (target: { distributionId: string; printerId: string }) =>
  `${target.distributionId}/${target.printerId}`;

/**
 * Puts a plate's current version on printers ahead of a start (M2b spec 3.3). What waits is stored; a
 * printer that can take its file and a free turn set it going. At most `printerUploadConcurrency`
 * files are handed over at a time, so a start's upload finds no line of them in front of it.
 */
export class PrinterDistributions {
  readonly #deps: DistributionDeps;
  readonly #sending = new Map<string, Sending>();
  readonly #signals = new Map<string, string>();
  #settled: Promise<void> = Promise.resolve();
  #pumping = false;
  #passing: Promise<void> = Promise.resolve();
  #pumpAgain = false;
  #stopped = false;
  #cancelRetry: (() => void) | null = null;

  constructor(deps: DistributionDeps) {
    this.#deps = deps;
  }

  /** Picks up what a restart cut off and follows the printers. */
  async start(): Promise<void> {
    const { distributions, hooks, clock } = this.#deps;
    await distributions.interrupted(clock.now());
    await this.#planRetry();
    await this.#tellAll();
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      const { connection, job } = view.snapshot;
      const signal = `${connection}/${view.mode}/${job?.state ?? ''}`;
      if (this.#signals.get(view.id) === signal) return;
      this.#signals.set(view.id, signal);
      this.#pump();
    });
    hooks.runChanged.tapPromise(TAP, async ({ upload }) => {
      if (upload === undefined) this.#pump();
    });
    this.#pump();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#cancelRetry?.();
    await this.#passing;
    for (const { controller } of this.#sending.values()) controller.abort();
    await this.#settled;
  }

  /** Sends the plate's current version to the folders of these printers. Returns the distribution. */
  async distribute(input: {
    plateId: string;
    printerIds: string[];
    by: string | null;
  }): Promise<string> {
    const { plate, version, sizeBytes } = await this.#current(input.plateId);
    const folders = new Set<string>();
    const printed = await printedProfiles(this.#deps.models);
    for (const printerId of input.printerIds) {
      const printer = await this.#deps.printers.get(printerId);
      if (printer === null) throw new DistributeRefused('printer_not_found', 'No such printer');
      if (!printed(printer.profileId).includes(plate.printerProfileId)) {
        throw new DistributeRefused('wrong_profile', `${printer.name} has another profile`);
      }
      if (this.#short(printerId, sizeBytes)) {
        throw new DistributeRefused('no_space', `${printer.name} has too little free space`);
      }
      const folder = await this.#deps.printers.folderPrinters(printerId);
      folders.add(folder[0]?.id ?? printerId);
    }
    const id = await this.#deps.distributions.add(
      {
        plateId: plate.id,
        versionId: version.id,
        startedBy: input.by,
        printerIds: [...folders],
      },
      this.#deps.clock.now(),
    );
    await this.#changed(plate.id);
    this.#pump();
    return id;
  }

  /** A plate has a new version: older waits end, and it may go out by itself. */
  async versionAdded(versionId: string): Promise<void> {
    const { distributions, clock, settings, printers, plates } = this.#deps;
    const plateId = (await plates.version(versionId))?.plateId;
    if (plateId === undefined) return;
    const dropped = await distributions.dropOlder(plateId, versionId, clock.now());
    for (const target of dropped) this.#sending.get(keyOf(target))?.controller.abort();
    await this.#tellAll();
    await this.#changed(plateId);
    if (effectiveSettings(await settings.farm(), {}).filesAutoDistribute !== 'on') return;
    const { plate, sizeBytes } = await this.#current(plateId);
    const working = [];
    const printed = await printedProfiles(this.#deps.models);
    for (const printer of await printers.list()) {
      if (!printed(printer.profileId).includes(plate.printerProfileId)) continue;
      if (this.#deps.farm.view(printer.id)?.mode === 'out_of_service') continue;
      if (this.#short(printer.id, sizeBytes)) continue;
      working.push(printer.id);
    }
    await this.distribute({ plateId, printerIds: working, by: null });
  }

  /** A version was deleted: what of it still waits or is on its way stops (spec 5.2). */
  async versionDropped(versionId: string): Promise<void> {
    const { distributions, clock, plates } = this.#deps;
    const plateId = (await plates.version(versionId))?.plateId;
    if (plateId === undefined) return;
    const dropped = await distributions.dropVersion(versionId, clock.now());
    for (const target of dropped) this.#sending.get(keyOf(target))?.controller.abort();
    await this.#tellAll();
    await this.#changed(plateId);
  }

  /** Stops what is unfinished, files on their way included; with `printerId` only that folder. */
  async cancel(id: string, printerId: string | null): Promise<StoredDistribution | null> {
    const { distributions, clock } = this.#deps;
    const found = await distributions.get(id);
    if (found === null) return null;
    const owner = printerId === null ? null : await this.#ownerOf(printerId);
    const stopped = await distributions.cancel(id, owner, clock.now());
    for (const stoppedId of stopped) {
      this.#sending.get(keyOf({ distributionId: id, printerId: stoppedId }))?.controller.abort();
    }
    await this.#tell(id);
    await this.#changed(found.plateId);
    return found;
  }

  /**
   * Puts failed folders back in line; with `printerId` only that one. Once no folder of it is left
   * failed, its failure notification closes: a new failure is told anew.
   */
  async retry(id: string, printerId: string | null): Promise<StoredDistribution | null> {
    const { distributions, clock } = this.#deps;
    const found = await distributions.get(id);
    if (found === null) return null;
    // A start prints only the current version, so another one stays where it failed.
    const plate = await this.#deps.plates.get(found.plateId);
    const current = plate === null ? undefined : sendable(plate);
    if (current?.id !== found.versionId) return found;
    const owner = printerId === null ? null : await this.#ownerOf(printerId);
    await distributions.retry(id, owner, clock.now());
    const after = await distributions.get(id);
    if (after?.targets.every((target) => target.state !== 'failed') === true) {
      await this.#deps.farm
        .closeAbout(
          'distribution_failed',
          null,
          'retried',
          (notice) =>
            notice.upload?.plateId === found.plateId &&
            notice.upload.versionNumber === current.number,
        )
        .catch((error: unknown) => this.#deps.onHookError(error, 'closeAbout'));
    }
    await this.#changed(found.plateId);
    this.#pump();
    return found;
  }

  /** What each printer that gets a file now has got of it, for the farm's tiles and table. */
  receiving(): Array<{ printerId: string; sentBytes: number; totalBytes: number }> {
    return [...this.#sending.values()].map(({ through, sentBytes, totalBytes }) => ({
      printerId: through,
      sentBytes,
      totalBytes,
    }));
  }

  async overview(plateId: string): Promise<PrintersWithFiles | null> {
    const { plates, printers, plateFiles, files, farm, distributions } = this.#deps;
    const plate = await plates.get(plateId);
    if (plate === null) return null;
    const version = sendable(plate) ?? null;
    const { marked } = version === null ? { marked: null } : await plateFiles.files(version.id);
    const stored = marked === null ? null : await files.stat(marked);
    const numbers = new Map(plate.versions.map(({ id, number }) => [id, number]));

    const printed = await printedProfiles(this.#deps.models);
    const ofProfile = (await printers.list()).filter((printer) =>
      printed(printer.profileId).includes(plate.printerProfileId),
    );
    const heldBy = new Map<string, Awaited<ReturnType<PrinterFileService['holdings']>>>();
    const rows = [];
    for (const printer of ofProfile) {
      const folderOwnerId = printer.filesFromPrinterId ?? printer.id;
      const held =
        heldBy.get(folderOwnerId) ??
        (await this.#deps.printerFiles.holdings(printer.id, new Set(numbers.keys())));
      heldBy.set(folderOwnerId, held);
      rows.push({
        id: printer.id,
        name: printer.name,
        folderOwnerId,
        holds: held
          .map((file) => ({ ...file, number: numbers.get(file.versionId) ?? 0 }))
          .sort((a, b) => b.number - a.number),
        freeBytes: farm.hostInfo(printer.id)?.disk?.freeBytes ?? null,
      });
    }

    const unfinished = version === null ? null : await distributions.current(version.id);
    return {
      current:
        version === null || stored === null
          ? null
          : { versionId: version.id, number: version.number, sizeBytes: stored.sizeBytes },
      printers: rows,
      distribution: unfinished === null ? null : await this.#view(unfinished),
    };
  }

  async #view(found: StoredDistribution): Promise<PrintersWithFiles['distribution']> {
    const users = found.startedBy === null ? [] : await this.#deps.accounts.listUsers();
    const targets = [];
    for (const target of found.targets) {
      const sending = this.#sending.get(keyOf(target));
      targets.push({
        printerId: target.printerId,
        state: target.state,
        waitingFor: target.state === 'waiting' ? await this.#waitingFor(target.printerId) : null,
        sentBytes: sending?.sentBytes ?? 0,
        totalBytes: sending?.totalBytes ?? 0,
        retryAt: target.retryAt,
        problem: target.problem,
      });
    }
    return {
      id: found.id,
      versionId: found.versionId,
      startedBy: users.find((user) => user.id === found.startedBy)?.username ?? null,
      startedAt: found.createdAt,
      targets,
    };
  }

  async #current(plateId: string) {
    const plate = await this.#deps.plates.get(plateId);
    if (plate === null) throw new DistributeRefused('plate_not_found', 'No such plate');
    const version = sendable(plate);
    const { marked } =
      version === undefined ? { marked: null } : await this.#deps.plateFiles.files(version.id);
    const stored = marked === null ? null : await this.#deps.files.stat(marked);
    if (version === undefined || stored === null) {
      throw new DistributeRefused('no_marked_file', 'The current version has no file for printers');
    }
    return { plate, version, sizeBytes: stored.sizeBytes };
  }

  #short(printerId: string, sizeBytes: number): boolean {
    const free = this.#deps.farm.hostInfo(printerId)?.disk?.freeBytes;
    return free !== undefined && free < sizeBytes;
  }

  async #ownerOf(printerId: string): Promise<string> {
    const [owner] = await this.#deps.printers.folderPrinters(printerId);
    return owner?.id ?? printerId;
  }

  /** A printer of the folder that may take a file now: online, not printing, not starting a print. */
  async #free(ownerId: string): Promise<string | null> {
    const { printers, farm, runs } = this.#deps;
    for (const { id } of await printers.folderPrinters(ownerId)) {
      const snapshot = farm.view(id)?.snapshot;
      if (snapshot?.connection !== 'online') continue;
      if (snapshot.job?.state === 'printing' || snapshot.job?.state === 'paused') continue;
      if ((await runs.open(id)) === null) return id;
    }
    return null;
  }

  async #anyOnline(ownerId: string): Promise<boolean> {
    const folder = await this.#deps.printers.folderPrinters(ownerId);
    return folder.some(({ id }) => this.#deps.farm.view(id)?.snapshot.connection === 'online');
  }

  async #waitingFor(ownerId: string): Promise<WaitingFor> {
    if ((await this.#free(ownerId)) !== null) return 'turn';
    return (await this.#anyOnline(ownerId)) ? 'print_end' : 'online';
  }

  /** Sets files going while turns are free; a call during a pass makes one more pass. */
  #pump(): void {
    if (this.#stopped) return;
    if (this.#pumping) {
      this.#pumpAgain = true;
      return;
    }
    this.#pumping = true;
    this.#passing = this.#pass()
      .catch((error: unknown) => this.#deps.onHookError(error, TAP))
      .finally(() => {
        this.#pumping = false;
        if (this.#pumpAgain) {
          this.#pumpAgain = false;
          this.#pump();
        }
      });
  }

  async #pass(): Promise<void> {
    const { distributions, settings, printers } = this.#deps;
    const limit = effectiveSettings(await settings.farm(), {}).printerUploadConcurrency;
    if (this.#sending.size >= limit) return;
    const busy = new Set([...this.#sending.keys()].map((key) => key.split('/')[1]));
    for (const target of await distributions.waiting()) {
      if (this.#stopped || this.#sending.size >= limit) return;
      if (busy.has(target.printerId)) continue;
      if ((await printers.folderPrinters(target.printerId)).length === 0) {
        await this.#giveUp(target);
        continue;
      }
      const through = await this.#free(target.printerId);
      if (through === null || this.#stopped) continue;
      busy.add(target.printerId);
      await this.#begin(target, through);
    }
  }

  /** The folder's printers are gone from the farm, so nothing would ever take the file. */
  async #giveUp(target: SendableTarget): Promise<void> {
    const { distributions, clock } = this.#deps;
    await distributions.cancel(target.distributionId, target.printerId, clock.now());
    await this.#changed(target.plateId);
  }

  async #begin(target: SendableTarget, through: string): Promise<void> {
    const { distributions, clock } = this.#deps;
    const sending: Sending = {
      controller: new AbortController(),
      plateId: target.plateId,
      through,
      sentBytes: 0,
      totalBytes: 0,
    };
    // In the map first, so that a stop from now on finds something to abort.
    this.#sending.set(keyOf(target), sending);
    const moved = await distributions.move(
      target.distributionId,
      target.printerId,
      'waiting',
      { state: 'sending', attempts: target.attempts },
      clock.now(),
    );
    if (!moved) {
      this.#sending.delete(keyOf(target));
      return;
    }
    await this.#changed(target.plateId);
    const send = this.#send(target, sending).catch((error: unknown) =>
      this.#deps.onHookError(error, TAP),
    );
    this.#settled = Promise.all([this.#settled, send]).then(() => undefined);
  }

  async #send(target: SendableTarget, sending: Sending): Promise<void> {
    const { distributions, clock } = this.#deps;
    const { controller, through } = sending;
    try {
      await this.#deps.printerFiles.ensure(
        through,
        target.versionId,
        controller.signal,
        (sentBytes, totalBytes) => {
          sending.sentBytes = sentBytes;
          sending.totalBytes = totalBytes;
          void this.#changed(target.plateId, through, { sentBytes, totalBytes });
        },
      );
      await distributions.move(
        target.distributionId,
        target.printerId,
        'sending',
        { state: 'done' },
        clock.now(),
      );
    } catch (error) {
      if (!controller.signal.aborted) await this.#broke(target, error);
    } finally {
      this.#sending.delete(keyOf(target));
    }
    if (this.#stopped) return;
    await this.#tell(target.distributionId);
    // With the printer, so that the stream forgets a report of its bytes still held back.
    await this.#changed(target.plateId, through);
    this.#pump();
  }

  /** A broken upload: a printer gone waits for its return, a first break has a second try. */
  async #broke(target: SendableTarget, error: unknown): Promise<void> {
    const { distributions, clock } = this.#deps;
    const { distributionId, printerId, attempts } = target;
    const problem = problemOf(error);
    const move = (change: Parameters<DistributionRepository['move']>[3]) =>
      distributions.move(distributionId, printerId, 'sending', change, clock.now());
    if (problem === 'unavailable' && !(await this.#anyOnline(printerId))) {
      await move({ state: 'waiting' });
    } else if (problem === 'unavailable' && attempts === 0) {
      await move({
        state: 'retry',
        attempts: 1,
        retryAt: new Date(clock.now().getTime() + RETRY_MS),
      });
      await this.#planRetry();
    } else {
      await move({ state: 'failed', problem });
    }
  }

  /** One timer for the nearest retry; its firing puts what is due in line and plans the next. */
  async #planRetry(): Promise<void> {
    const { distributions, schedule, clock } = this.#deps;
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    const next = await distributions.nextRetry();
    if (next === null || this.#stopped) return;
    const wait = Math.max(0, next.getTime() - clock.now().getTime());
    this.#cancelRetry = schedule.after(wait, () => {
      void this.#retryDue().catch((error: unknown) => this.#deps.onHookError(error, TAP));
    });
  }

  async #retryDue(): Promise<void> {
    const { distributions, clock } = this.#deps;
    const due = await distributions.dueRetries(clock.now());
    await this.#planRetry();
    for (const id of due) {
      const found = await distributions.get(id);
      if (found !== null) await this.#changed(found.plateId);
    }
    await this.#tellAll();
    this.#pump();
  }

  async #tellAll(): Promise<void> {
    for (const id of await this.#deps.distributions.withUntold()) await this.#tell(id);
  }

  /**
   * One notification for the failures of a distribution, once nothing of it is under way or in line
   * for a turn, so that many printers failing together are one message (M2b spec 9).
   */
  async #tell(id: string): Promise<void> {
    const { distributions, printers, plates, accounts, farm } = this.#deps;
    const found = await distributions.get(id);
    if (found === null) return;
    for (const { state, printerId } of found.targets) {
      if (state === 'sending' || state === 'retry') return;
      // In line for a turn: its outcome belongs in the same message.
      if (state === 'waiting' && (await this.#free(printerId)) !== null) return;
    }
    const failed = await distributions.untold(id);
    if (failed.length === 0) return;
    const names = [];
    for (const printerId of failed) {
      const printer = await printers.get(printerId);
      if (printer !== null) names.push(printer.name);
    }
    const plate = await plates.get(found.plateId);
    const recipientIds =
      found.startedBy !== null
        ? [found.startedBy]
        : (await accounts.listUsers())
            .filter((user) => user.permissions.includes('files.distribute'))
            .map((user) => user.id);
    await farm.announce(
      'distribution_failed',
      names.sort((a, b) => a.localeCompare(b)).join(', '),
      { recipientIds, toGroupChats: false },
      {
        upload: {
          uploadId: null,
          fileName: plate?.name ?? '',
          plateId: found.plateId,
          plateName: plate?.name ?? null,
          versionNumber:
            plate?.versions.find((version) => version.id === found.versionId)?.number ?? null,
          slicer: null,
          reasons: [],
          mismatch: null,
          printRequested: false,
        },
      },
    );
  }

  async #changed(
    plateId: string,
    printerId?: string,
    upload?: { sentBytes: number; totalBytes: number },
  ): Promise<void> {
    await callSafely(
      this.#deps.hooks.distributionChanged,
      {
        plateId,
        ...(printerId === undefined ? {} : { printerId }),
        ...(upload === undefined ? {} : { upload }),
      },
      this.#deps.onHookError,
    );
  }
}

/** The code a failed upload is kept under; only `unavailable` is worth a second try. */
function problemOf(error: unknown): string {
  if (error instanceof VersionFileDamagedError) return 'file_damaged';
  if (error instanceof VersionFileMissingError) return 'file_missing';
  if (error instanceof PrinterUploadError) return error.code;
  if (error instanceof PrinterFileError) return 'unavailable';
  return 'unavailable';
}
