import {
  type ClearOutcome,
  type Clock,
  callSafely,
  currentSpools,
  type FarmHooks,
  type FarmRuntime,
  followJob,
  heldSpools,
  type JobSnapshot,
  landingLines,
  loadedSlots,
  type PauseChangeNotice,
  type PrinterView,
  type PrintRun,
  pauseChangeAt,
  printingSlot,
  type RunState,
  runFilaments,
  settlement,
} from '@plastic-barrel/core';
import {
  type ColourRepository,
  OpenRunError,
  type PartRepository,
  type PlateRepository,
  type PrinterFileRepository,
  type PrintRunRepository,
  type StockRepository,
} from '@plastic-barrel/db';
import { announceTouched } from './order-events.ts';
import { loadText, pauseChangeDetails } from './pause-change.ts';

const TAP = 'run-tracker';

function isToolRun(version: { slots: Array<{ feed: string }> }): boolean {
  return version.slots.filter((slot) => slot.feed === 'tool').length > 1;
}

/** The states a start passes before the printer has it; a restart ends these (M2b plan R10). */
const UNFINISHED_STARTS: ReadonlySet<RunState> = new Set([
  'waiting_for_power',
  'uploading',
  'preheating',
  'starting',
]);

export interface RunTrackerDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  stock: StockRepository;
  plates: PlateRepository;
  colours: ColourRepository;
  parts: PartRepository;
  printerFiles: PrinterFileRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** What a printer says that can move its run; the rest of a snapshot changes all the time. */
function runSignals(view: PrinterView): string {
  const { connection, klippy, job } = view.snapshot;
  return JSON.stringify([
    connection,
    klippy,
    job.state,
    job.filename,
    view.spool?.id,
    job.excludedObjects,
  ]);
}

/**
 * Follows open runs on their printers and settles ended ones when a plate is cleared (M2b spec 4,
 * plan R13). Work on one printer runs one step at a time, in the order it came.
 */
export class RunTracker {
  readonly #deps: RunTrackerDeps;
  readonly #chains = new Map<string, Promise<void>>();
  readonly #signals = new Map<string, string>();
  /** The active spool last seen during a printer's run. */
  readonly #activeSpools = new Map<string, { runId: string; spoolId: string }>();
  /** A version a print announced before the printer showed the print, by printer. */
  readonly #heard = new Map<string, string>();
  #stopped = false;

  constructor(deps: RunTrackerDeps) {
    this.#deps = deps;
  }

  /** Ends the starts a restart cut off (R10), then follows every printer. */
  async start(): Promise<void> {
    const { runs, hooks, farm, clock } = this.#deps;
    for (const run of await runs.openRuns()) {
      if (!UNFINISHED_STARTS.has(run.state)) continue;
      await runs.setState(run.id, 'ended', clock.now(), {
        outcome: 'error',
        reason: 'the manager restarted',
      });
      await this.#raise(run.id, run.printerId);
    }
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      const signals = runSignals(view);
      if (this.#signals.get(view.id) === signals) return;
      this.#signals.set(view.id, signals);
      void this.#enqueue(view.id, () => this.#follow(view.id));
    });
    hooks.runChanged.tapPromise(TAP, async ({ printerId }) => {
      if (printerId !== null) void this.#enqueue(printerId, () => this.#follow(printerId));
    });
    hooks.plateCleared.tapPromise(TAP, async ({ printers, by }) => {
      await Promise.all(
        printers.map(({ id, outcome, runId }) =>
          this.#enqueue(id, () => this.#settle(id, outcome, runId ?? null, by)),
        ),
      );
    });
    hooks.printAnnounced.tapPromise(TAP, async ({ printerId, versionId }) => {
      void this.#enqueue(printerId, () => this.#announced(printerId, versionId));
    });
    hooks.pauseChange.tapPromise(TAP, ({ printer }) => this.#changeNotice(printer.id));
    for (const view of farm.views()) void this.#enqueue(view.id, () => this.#follow(view.id));
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all(this.#chains.values());
  }

  #enqueue(printerId: string, work: () => Promise<void>): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const tail = this.#chains.get(printerId) ?? Promise.resolve();
    const next = tail.then(work).catch((error: unknown) => this.#deps.onHookError(error, TAP));
    this.#chains.set(printerId, next);
    return next;
  }

  async #raise(runId: string, printerId: string | null): Promise<void> {
    await callSafely(this.#deps.hooks.runChanged, { runId, printerId }, this.#deps.onHookError);
  }

  async #follow(printerId: string): Promise<void> {
    const { farm, runs, clock } = this.#deps;
    const view = farm.view(printerId);
    const run = await runs.open(printerId);
    await this.#holdSpools(printerId, run);
    if (view === null) return;
    if (run === null) {
      this.#activeSpools.delete(printerId);
      await this.#adopt(view);
      return;
    }
    const { connection, klippy, job } = view.snapshot;
    // Until Klipper is ready the job in a snapshot is empty or old, and says nothing.
    const step = followJob(run, job, klippy === 'ready' ? connection : 'connecting');
    let current = run;
    const entered = step?.state === 'paused';
    // The list is kept before the run ends, so whoever hears of the end finds it.
    if (step?.state === 'ended') await this.#storeExcluded(run, job, true);
    if (step !== null) {
      const moved = await runs.setState(run.id, step.state, clock.now(), step);
      if (moved === null) return;
      current = moved;
      await this.#raise(run.id, printerId);
    }
    // The adapter forgets why a job paused when the manager restarts; the farm keeps it.
    const pauseCause = job.pauseCause ?? farm.pauseCause(printerId);
    current = await this.#stepChange(current, { ...job, pauseCause }, entered);
    if (current.state !== 'ended') await this.#storeExcluded(current, job, false);
    if (current.state !== 'printing') return;
    await this.#recordSpool(current, view);
    await this.#readJobId(current, printerId);
  }

  /**
   * Keeps the objects the printer was told to skip on the run, while it prints or is paused and once
   * more when it ends (M2c R8), and tells the orders of its batches, so their demand moves at once.
   * Only the run's own job speaks for it: a job that stands by, as after a Klipper restart, or a
   * print that replaced it has a list of its own.
   */
  async #storeExcluded(run: PrintRun, job: JobSnapshot, ending: boolean): Promise<void> {
    const live = run.state === 'printing' || run.state === 'paused';
    if (job.excludedObjects === null || job.filename !== run.path || job.state === 'standby')
      return;
    if (!live && !ending) return;
    const known = run.excludedObjects ?? [];
    const names = job.excludedObjects;
    if (names.length === known.length && names.every((name, index) => name === known[index])) {
      return;
    }
    const { runs, hooks, onHookError } = this.#deps;
    await runs.setExcluded(run.id, names);
    await this.#raise(run.id, run.printerId);
    const orderIds = new Set<string>();
    for (const line of run.allocation) if (line.orderId !== null) orderIds.add(line.orderId);
    await announceTouched(hooks, { orderIds: [...orderIds], partIds: [] }, onHookError);
  }

  /** What the run's tools keep on the printer (spec 6.2); a run of one spool keeps nothing more. */
  async #holdSpools(printerId: string, run: PrintRun | null): Promise<void> {
    const { farm, plates } = this.#deps;
    const version =
      run === null || run.versionId === null || run.slots.length < 2
        ? null
        : await plates.version(run.versionId);
    farm.holdSpools(printerId, run === null || version === null ? [] : heldSpools(run, version));
  }

  /**
   * A print the manager did not start becomes a run when it is seen (spec 4.4): of the version whose
   * file it is, or that it announced, else of a file unknown. It has no allocation.
   */
  async #adopt(view: PrinterView): Promise<void> {
    const { runs, plates, clock } = this.#deps;
    const { connection, klippy, job } = view.snapshot;
    if (connection !== 'online' || klippy !== 'ready' || job.filename === null) return;
    if (job.state !== 'printing' && job.state !== 'paused') return;
    const heard = this.#heard.get(view.id) ?? null;
    this.#heard.delete(view.id);
    const versionId = (await this.#recordedVersion(view.id, job.filename)) ?? heard;
    const version = versionId === null ? null : await plates.version(versionId);
    try {
      const run = await runs.create({
        printerId: view.id,
        printerName: view.name,
        versionId: version?.id ?? null,
        source: version === null ? 'external' : 'printer',
        startedBy: null,
        path: job.filename,
        state: job.state,
        yields: version?.yields ?? {},
        allocation: [],
        slots: loadedSlots(view.spool, version?.slots.length ?? 1),
        overrides: { block: null, overBudget: false },
        at: clock.now(),
      });
      await this.#raise(run.id, view.id);
    } catch (error) {
      if (!(error instanceof OpenRunError)) throw error;
    }
  }

  /** The version of a file the manager recorded on this printer, while it has the same size and time. */
  async #recordedVersion(printerId: string, path: string): Promise<string | null> {
    const { farm, printerFiles } = this.#deps;
    const records = await printerFiles.forPrinter(printerId);
    const record = records.find((file) => file.path === path);
    if (record === undefined || record.versionId === null) return null;
    const slash = path.lastIndexOf('/');
    const entries = await farm
      .adapter(printerId)
      ?.gcodeDirectory?.(slash === -1 ? '' : path.slice(0, slash))
      .catch(() => undefined);
    const entry = entries?.find((candidate) => candidate.path === path);
    const same =
      entry?.sizeBytes === record.sizeBytes &&
      entry?.modifiedAt.getTime() === record.modifiedAt.getTime();
    return same ? record.versionId : null;
  }

  /** A print said which version it is: a renamed copy is known by this alone (spec 4.4). */
  async #announced(printerId: string, versionId: string): Promise<void> {
    const { runs, plates } = this.#deps;
    const run = await runs.open(printerId);
    if (run === null) {
      this.#heard.set(printerId, versionId);
      return;
    }
    if (run.source !== 'external') return;
    const version = await plates.version(versionId);
    if (version === null) return;
    await runs.identify(run.id, version);
    await this.#raise(run.id, printerId);
  }

  /**
   * Marks a pause as a filament change when it begins, and passes the change when the print goes on.
   * The mark stays through the pause: a sensor that reads empty while a person swaps the filament
   * does not make it a runout. Only the pause's start decides, so a person's "not a change" holds.
   */
  async #stepChange(run: PrintRun, job: JobSnapshot, entered: boolean): Promise<PrintRun> {
    const { runs, plates } = this.#deps;
    if (run.atChange && run.state === 'printing') {
      const passed = await runs.passChange(run.id);
      await this.#raise(run.id, run.printerId);
      return passed;
    }
    if (!entered || run.versionId === null) return run;
    const version = await plates.version(run.versionId);
    const change = version === null ? null : pauseChangeAt(run, version, job);
    if (change === null) return run;
    const marked = await runs.markAtChange(run.id, change.index);
    await this.#raise(run.id, run.printerId);
    return marked;
  }

  /** What to load, when the pause a printer just went into is a filament change (spec 6.1). */
  async #changeNotice(printerId: string): Promise<PauseChangeNotice | undefined> {
    const { runs, plates, colours, parts } = this.#deps;
    let notice: PauseChangeNotice | undefined;
    await this.#enqueue(printerId, async () => {
      await this.#follow(printerId);
      const run = await runs.open(printerId);
      const details =
        run === null ? null : await pauseChangeDetails({ plates, colours, parts }, run);
      if (details !== null) notice = { load: loadText(details) };
    });
    return notice;
  }

  /** Moonraker's job id, once, when the printer's newest job is the run's file (R12). */
  async #readJobId(run: PrintRun, printerId: string): Promise<void> {
    if (run.jobId !== null) return;
    const last = await this.#deps.farm.adapter(printerId)?.lastJob?.();
    if (last?.filename === run.path && last !== undefined && last !== null) {
      await this.#deps.runs.setJobId(run.id, last.jobId);
    }
  }

  /**
   * The active spool changing during the print is a change of the slot printing (spec 4.2). A spool
   * some slot has already is a tool change, which a macro may follow with the active spool. On
   * several tools the spools a person confirmed need not include the active one, so only a change
   * from the spool first seen counts.
   */
  async #recordSpool(run: PrintRun, view: PrinterView): Promise<void> {
    const { spool } = view;
    if (spool === null || spool.source !== 'spoolman' || run.slots.length === 0) return;
    if (spool.id === null) return;
    const version =
      run.slots.length < 2 || run.versionId === null
        ? null
        : await this.#deps.plates.version(run.versionId);
    const printerId = view.id;
    const last = this.#activeSpools.get(printerId);
    const seen = last?.runId === run.id ? last.spoolId : undefined;
    this.#activeSpools.set(printerId, { runId: run.id, spoolId: spool.id });
    if (version !== null && isToolRun(version) && (seen === undefined || seen === spool.id)) return;
    if (currentSpools(run).includes(spool.id)) return;
    if (run.overrides.replacedSpools?.includes(spool.id) === true) return;
    await this.#deps.runs.recordSpoolChange(run.id, {
      slot: version === null ? 0 : printingSlot(run, version, view.snapshot.activeTool),
      at: this.#deps.clock.now(),
      spoolId: spool.id,
      filamentId: spool.filamentId,
      manual: null,
    });
    await this.#raise(run.id, view.id);
  }

  /**
   * Settles the printer's ended runs by what the person said of the plate (M2b R13, M2c spec 4).
   * The outcome goes to the run on the plate: `runId` when the clear named it, else the run waiting
   * now. Older runs still unsettled left the bed when a later print started: complete ones land as
   * good, cancelled or failed ones land nothing.
   */
  async #settle(
    printerId: string,
    outcome: ClearOutcome,
    runId: string | null,
    by: string | null,
  ): Promise<void> {
    const { runs } = this.#deps;
    const onPlate = runId ?? (await runs.waitingRun(printerId))?.id ?? null;
    for (const run of await runs.unsettled(printerId)) {
      await this.#settleRun(run, run.id === onPlate ? outcome : 'good', by);
    }
  }

  /**
   * Keeps the run's rejects and mark, lands its good lines and marks it settled, all in one
   * transaction (M2c R7); a run that settled meanwhile is left alone, so its parts land once. A
   * cancelled or failed run delivered nothing: it settles with no rejects and lands nothing. The
   * orders whose running work the run ended hear of it even when nothing landed.
   */
  async #settleRun(run: PrintRun, outcome: ClearOutcome, by: string | null): Promise<void> {
    const { runs, stock, plates, clock, hooks, onHookError } = this.#deps;
    const delivered = run.outcome === 'complete';
    const lines = delivered ? landingLines(run) : [];
    // Before the settle the printer's exclusions live only in `excluded_objects`.
    const excluded = (await runs.excludedParts([run])).get(run.id) ?? {};
    const known = { ...run.rejects };
    for (const [partId, count] of Object.entries(excluded)) {
      known[partId] = (known[partId] ?? 0) + count;
    }
    const { rejects, details, land } = settlement(lines, outcome, known, excluded);
    const version =
      land.length === 0 || run.versionId === null ? null : await plates.version(run.versionId);
    const settled = await runs.settle(
      run.id,
      clock.now(),
      delivered ? { rejects, ...(details === null ? {} : { details }) } : {},
      (trx) =>
        land.length === 0
          ? Promise.resolve(null)
          : stock.recordGoodParts(
              { runId: run.id, lines: land, filaments: runFilaments(run, version?.roles ?? []) },
              { userId: by },
              trx,
            ),
    );
    if (settled === null) return;
    const touched = settled.landed ?? { orderIds: [], partIds: [] };
    const orderIds = new Set(touched.orderIds);
    for (const line of lines) if (line.orderId !== null) orderIds.add(line.orderId);
    await announceTouched(hooks, { ...touched, orderIds: [...orderIds] }, onHookError);
    // One notification per printer says some runs wait for numbers; entering them closes it.
    if (details === 'needs_details' && run.printerId !== null) {
      try {
        await this.#deps.farm.announceOnce('run_needs_details', {
          id: run.printerId,
          name: run.printerName,
        });
      } catch (error) {
        onHookError(error, TAP);
      }
    }
    await this.#raise(run.id, run.printerId);
  }
}
