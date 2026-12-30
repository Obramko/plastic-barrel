import {
  type ClearOutcome,
  type Clock,
  callSafely,
  currentSpools,
  type FarmHooks,
  type FarmRuntime,
  type FileRepeat,
  followJob,
  HeldTargets,
  HISTORY_GIVE_UP_MS,
  headsForSlots,
  heldSpools,
  type JobSnapshot,
  loadedSlots,
  madeLines,
  PassWatch,
  type PauseChangeNotice,
  type PauseChangePlan,
  type PlateVersion,
  type PrinterView,
  type PrintRun,
  passesLeft,
  pauseChangeAt,
  printingSlot,
  type RunDetails,
  type RunState,
  type RunStep,
  settlement,
} from '@plastic-barrel/core';
import {
  type AccountRepository,
  type ColourRepository,
  type NewRun,
  type NextPass,
  OpenRunError,
  type PartRepository,
  type PlateRepository,
  type PlateUploadRepository,
  type PrinterFileRepository,
  type PrintRunRepository,
  type QueueRepository,
} from '@plastic-barrel/db';
import { loadText, pauseChangeDetails } from './pause-change.ts';
import {
  type EndingPass,
  type JobEnd,
  type LoopUnderWay,
  type PassRow,
  RunLoops,
} from './run-loops.ts';
import { oneOffReading, slotsAsLoaded } from './start-checks.ts';

const TAP = 'run-tracker';

/** How long after a failed pass on a returning printer the next snapshot tries again. */
const RETRY_MS = 10_000;

type SettleTransaction = Parameters<NextPass['settle']>[1];

function isToolRun(version: { slots: Array<{ feed: string }> }): boolean {
  return version.slots.filter((slot) => slot.feed === 'tool').length > 1;
}

/**
 * The head the active spool is on: the one printing when it holds the spool, else the only head that
 * does, for the printer may say which spool is active before it says which head prints. Null when no
 * head holds it, or several do and none of them prints: the news of the head is still to come.
 */
function headOfSpool({ spool, tools = [], snapshot }: PrinterView): number | null {
  if (spool === null || spool.id === null) return null;
  const heads = tools.filter((head) => head.spool?.id === spool.id).map(({ tool }) => tool);
  const active = snapshot.activeTool ?? 0;
  if (heads.includes(active)) return active;
  return heads.length === 1 ? (heads[0] ?? null) : null;
}

/** The active spool as last seen in a run, and the head it was on. */
interface SeenSpool {
  runId: string;
  spoolId: string;
  /** Null on a printer without heads. */
  head: number | null;
  /** The head whose spool the one slot of a file unknown follows; see `RunTracker.#ownHead`. */
  ownHead?: number;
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
  accounts: AccountRepository;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  plates: PlateRepository;
  queues: Pick<QueueRepository, 'row'>;
  colours: ColourRepository;
  parts: PartRepository;
  printerFiles: PrinterFileRepository;
  uploads: Pick<PlateUploadRepository, 'get'>;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
  /** Says how reading a returning printer's history went when it failed; the app's logger fits. */
  log: TrackerLog;
}

/** A logger in the shape of pino's: details first, then the message. */
export interface TrackerLog {
  warn(details: object, message: string): void;
  info(details: object, message: string): void;
  debug(details: object, message: string): void;
}

/** Whether a printer is reachable with Klipper running: the state a history can be read in. */
function isReady(view: PrinterView): boolean {
  return view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
}

/** Whether a printer is reachable and its job prints: the time its nozzle targets count (R26). */
function isPrinting(view: PrinterView): boolean {
  return isReady(view) && view.snapshot.job.state === 'printing';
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
    headOfSpool(view),
    job.excludedObjects,
  ]);
}

/**
 * A job that ended as the printer shows it; `print_duration` leaves pauses out. A printer that shows
 * another print or none by now says nothing of this one's time and filament.
 */
function endOfJob(run: PrintRun, step: RunStep, job: JobSnapshot, at: Date): JobEnd {
  const own = job.filename === run.path && job.state !== 'standby';
  return {
    outcome: step.outcome ?? 'error',
    ...(step.reason === undefined ? {} : { reason: step.reason }),
    at,
    jobS: !own || job.printDurationS === null ? null : Math.round(job.printDurationS),
    filamentMm: own ? (job.filamentUsedMm ?? null) : null,
  };
}

/**
 * Follows open runs on their printers and settles ended ones when a plate is cleared (M2b spec 4,
 * plan R13). Work on one printer runs one step at a time, in the order it came.
 */
export class RunTracker {
  readonly #deps: RunTrackerDeps;
  readonly #chains = new Map<string, Promise<void>>();
  readonly #signals = new Map<string, string>();
  /** The active spool last seen during a printer's run, its start included. */
  readonly #activeSpools = new Map<string, SeenSpool>();
  /** A version a print announced before the printer showed the print, by printer. */
  readonly #heard = new Map<string, string>();
  /** Whether each printer was last seen reachable, to tell when one comes back. */
  readonly #ready = new Map<string, boolean>();
  /** What runs, one printer at a time, when a printer comes back, before its run is followed. */
  readonly #comeBack: Array<(printerId: string) => Promise<void>> = [];
  /**
   * When the work on a printer's return first failed (its history could not be read) and last
   * failed, and how many tries failed, by printer. Until a pass succeeds, or the failure is
   * `HISTORY_GIVE_UP_MS` old, the live state does not end the printer's open run: it would end it
   * without the job's real outcome and time.
   */
  readonly #failedAt = new Map<string, { since: Date; last: Date; attempts: number }>();
  /** The job a printer still shows after its run was closed from the history; it is no new print. */
  readonly #ignored = new Map<string, string>();
  /** The open run of each printer whose print time from history the farm was told. */
  readonly #printTimeRuns = new Map<string, string>();
  /** How long the open run of each printer held its nozzle targets, counted since it was seen (R26). */
  readonly #held = new Map<string, { runId: string; count: HeldTargets }>();
  /** The files that print their plate several times, a run for each pass. */
  readonly #loops: RunLoops;
  #stopped = false;

  constructor(deps: RunTrackerDeps) {
    this.#deps = deps;
    this.#loops = new RunLoops({
      ...deps,
      onError: (error) => deps.onHookError(error, TAP),
      enqueue: (printerId, work) => this.#enqueue(printerId, work),
      settlement: async (run, mark, trx) => {
        const { rejects, details } = await this.#settlementOf(run, 'good', mark, trx);
        return { rejects, details };
      },
      stepped: (ended, opened) => this.#stepped(ended, opened),
    });
  }

  /** The pass of a printer's file that ends soon while another may follow; see `RunLoops.ending`. */
  ending(printerId: string): EndingPass | null {
    return this.#loops.ending(printerId);
  }

  /** Every pass that is about to end while another may follow; see `RunLoops.ending`. */
  endings(): EndingPass[] {
    return this.#loops.endings();
  }

  /** The loop the printer's file is in; see `RunLoops.underWay`. */
  loopUnderWay(printerId: string): LoopUnderWay | null {
    return this.#loops.underWay(printerId);
  }

  /** The row the pass after this run prints for, null for none; see `RunLoops.nextRow`. */
  nextRow(printerId: string, runId: string, row: PassRow): void {
    this.#loops.nextRow(printerId, runId, row);
  }

  /** Has the printer's file end after the pass of this run; see `RunLoops.endLoop`. */
  endLoop(printerId: string, runId: string): void {
    this.#loops.endLoop(printerId, runId);
  }

  /** How many passes the forecast sees in the printer's loop; see `RunLoops.notePlanned`. */
  notePassesPlanned(printerId: string, loopId: string, planned: number | null): void {
    this.#loops.notePlanned(printerId, loopId, planned);
  }

  /** Whether the plate clears itself changed: a print of it under way counts with it from now. */
  async plateChanged(plateId: string): Promise<void> {
    await this.#loops
      .plateChanged(plateId)
      .catch((error: unknown) => this.#deps.onHookError(error, TAP));
  }

  /** A pass gave way to the next one: what is known of the print by its run moves to the new one. */
  async #stepped(ended: PrintRun, opened: PrintRun): Promise<void> {
    const { printerId } = opened;
    if (printerId === null) return;
    const spool = this.#activeSpools.get(printerId);
    if (spool?.runId === ended.id) {
      this.#activeSpools.set(printerId, { ...spool, runId: opened.id });
    }
    await this.#countHeld(printerId, opened);
    await this.#raise(ended.id, printerId);
    await this.#raise(opened.id, printerId);
    if (ended.printedS !== null) this.refreshPrintTimes();
  }

  /**
   * Runs `work` for a printer when it comes back (and for every printer that is reachable when the
   * tracker starts), on the printer's own line of work and before its run is followed. Taken
   * before `start`.
   */
  onComeBack(work: (printerId: string) => Promise<void>): void {
    this.#comeBack.push(work);
  }

  /**
   * Reads the print time from history again for every printer the farm was told one for: the times of
   * finished runs changed, as when a run completes or a printer's history is read back, and a print
   * under way of the same version counts with the new time.
   */
  refreshPrintTimes(): void {
    for (const printerId of [...this.#printTimeRuns.keys()]) {
      this.#printTimeRuns.delete(printerId);
      void this.#enqueue(printerId, () => this.#follow(printerId));
    }
  }

  /** Ends the starts a restart cut off (R10), then follows every printer. */
  async start(): Promise<void> {
    const { runs, hooks, farm, clock } = this.#deps;
    for (const run of await runs.openRuns()) {
      if (!UNFINISHED_STARTS.has(run.state)) {
        // Before the farm looks at the printer: a print that ended meanwhile may have cleared itself.
        if (run.printerId !== null) await this.#loops.follow(run.printerId, run);
        continue;
      }
      await runs.setState(run.id, 'ended', clock.now(), {
        outcome: 'error',
        reason: 'the manager restarted',
      });
      await this.#raise(run.id, run.printerId);
    }
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      // Every snapshot counts here, before the ones that move no run are left out.
      this.#held
        .get(view.id)
        ?.count.seen(this.#deps.clock.now(), isPrinting(view), view.snapshot.heaters);
      this.#loops.seen(view);
      const signals = runSignals(view);
      const ready = isReady(view);
      // A pass that failed is tried again on a later snapshot, not on every one.
      const failed = this.#failedAt.get(view.id);
      const retry =
        ready &&
        failed !== undefined &&
        this.#deps.clock.now().getTime() - failed.last.getTime() >= RETRY_MS;
      if (!retry && this.#signals.get(view.id) === signals) return;
      this.#signals.set(view.id, signals);
      const back = ready && (retry || this.#ready.get(view.id) !== true);
      this.#ready.set(view.id, ready);
      void this.#enqueue(view.id, () => (back ? this.#returned(view.id) : this.#follow(view.id)));
    });
    hooks.runChanged.tapPromise(TAP, async ({ printerId }) => {
      if (printerId !== null) void this.#enqueue(printerId, () => this.#follow(printerId));
    });
    hooks.plateCleared.tapPromise(TAP, async ({ printers, by }) => {
      await Promise.all(
        printers.map(({ id, outcome, runId, rejectReasonId }) =>
          this.#enqueue(id, () =>
            this.#settle(id, outcome, runId ?? null, by, rejectReasonId ?? null),
          ),
        ),
      );
    });
    hooks.printAnnounced.tapPromise(TAP, async ({ printerId, versionId }) => {
      void this.#enqueue(printerId, () => this.#announced(printerId, versionId));
    });
    hooks.pauseChange.tapPromise(TAP, ({ printer }) => this.#changeNotice(printer.id));
    for (const view of farm.views()) {
      const ready = isReady(view);
      this.#ready.set(view.id, ready);
      void this.#enqueue(view.id, () => (ready ? this.#returned(view.id) : this.#follow(view.id)));
    }
  }

  /** A printer is reachable again: what must settle with its history comes before its run is followed. */
  async #returned(printerId: string): Promise<void> {
    const failures: unknown[] = [];
    for (const work of this.#comeBack) {
      try {
        await work(printerId);
      } catch (error) {
        failures.push(error);
      }
    }
    const before = this.#failedAt.get(printerId);
    if (failures.length > 0) {
      const now = this.#deps.clock.now();
      const failing = {
        since: before?.since ?? now,
        last: now,
        attempts: (before?.attempts ?? 0) + 1,
      };
      this.#failedAt.set(printerId, failing);
      this.#reportFailure(printerId, failing, before?.last ?? null, failures[0]);
    } else if (before !== undefined) {
      this.#failedAt.delete(printerId);
      const name = this.#deps.farm.view(printerId)?.name ?? printerId;
      this.#deps.log.info(
        { printerId, attempts: before.attempts + 1 },
        `Reconciled printer ${name} with its history after ${before.attempts} failed tries`,
      );
    }
    await this.#follow(printerId);
  }

  /**
   * Logs a failed pass on a returning printer. The first failure and the moment the failures pass
   * `HISTORY_GIVE_UP_MS` are warnings; the tries in between are retries of the same trouble.
   */
  #reportFailure(
    printerId: string,
    failing: { since: Date; last: Date; attempts: number },
    previous: Date | null,
    error: unknown,
  ): void {
    const { farm, log } = this.#deps;
    const name = farm.view(printerId)?.name ?? printerId;
    const details = { printerId, attempts: failing.attempts, err: error };
    const age = (at: Date) => at.getTime() - failing.since.getTime();
    if (failing.attempts === 1) {
      log.warn(
        details,
        `Could not reconcile printer ${name} with its history; trying again on a printer update ` +
          `at least ${RETRY_MS / 1000} s later, until it answers or goes away`,
      );
    } else if (
      age(failing.last) >= HISTORY_GIVE_UP_MS &&
      previous !== null &&
      age(previous) < HISTORY_GIVE_UP_MS
    ) {
      log.warn(
        details,
        `Printer ${name} has not answered its history for ${HISTORY_GIVE_UP_MS / 60_000} minutes; ` +
          'its live state may now end its open run, which then waits for a person to check it. ' +
          'Still trying',
      );
    } else {
      log.debug(details, `Could not reconcile printer ${name} with its history again`);
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all(this.#chains.values());
  }

  /** Runs `work` on the printer's line of work, after what came before it. */
  enqueue(printerId: string, work: () => Promise<void>): Promise<void> {
    return this.#enqueue(printerId, work);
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
    await this.#loops.follow(printerId, run);
    if (view === null) return;
    if (run === null) {
      await this.#countHeld(printerId, null);
      this.#activeSpools.delete(printerId);
      await this.#notePrintTime(printerId, null);
      await this.#adopt(view);
      return;
    }
    if (UNFINISHED_STARTS.has(run.state)) this.#noteFirstSpool(run, view);
    const { connection, klippy, job } = view.snapshot;
    // Until Klipper is ready the job in a snapshot is empty or old, and says nothing.
    let step = followJob(run, job, klippy === 'ready' ? connection : 'connecting');
    // Its history could not be read: the printer's state may update the run, but not end it.
    const failing = this.#failedAt.get(printerId);
    const givenUp =
      failing !== undefined &&
      clock.now().getTime() - failing.since.getTime() >= HISTORY_GIVE_UP_MS;
    if (step?.state === 'ended' && failing !== undefined && !givenUp) step = null;
    let current = run;
    const entered = step?.state === 'paused';
    // The list is kept before the run ends, so whoever hears of the end finds it.
    if (step?.state === 'ended') await this.#storeExcluded(run, job, true);
    if (entered) await this.#writeHeld(printerId, run.id);
    if (step?.state === 'ended') {
      // Ended without its history: nobody saw how, and the skipped objects may be lost.
      const ended = await this.#endRun(
        run,
        endOfJob(run, step, job, clock.now()),
        failing !== undefined,
      );
      if (ended === null) return;
      current = ended;
    } else if (step !== null) {
      const moved = await runs.setState(run.id, step.state, clock.now(), step);
      if (moved === null) return;
      current = moved;
      await this.#raise(run.id, printerId);
    }
    // The adapter forgets why a job paused when the manager restarts; the farm keeps it.
    const pauseCause = job.pauseCause ?? farm.pauseCause(printerId);
    current = await this.#stepChange(current, { ...job, pauseCause }, entered);
    if (current.state !== 'ended') await this.#storeExcluded(current, job, false);
    await this.#countHeld(printerId, current);
    await this.#notePrintTime(printerId, current.state === 'ended' ? null : current);
    if (current.state !== 'printing') return;
    await this.#recordSpool(current, view);
    await this.#readJobId(current, printerId);
  }

  /**
   * Ends the run of a job that is over. For a file that repeats its plate the passes nobody saw end
   * become runs first, and the last one settles when the plate's code took the parts off. `unseen`
   * marks what lands for a person to check.
   */
  async #endRun(run: PrintRun, end: JobEnd, unseen: boolean): Promise<PrintRun | null> {
    const { runs } = this.#deps;
    const last = await this.#loops.finish(run, end);
    const { outcome, reason, printedS, check, clears } = last;
    const ended = await runs.setState(last.run.id, 'ended', end.at, {
      outcome,
      ...(reason === undefined ? {} : { reason }),
      ...(printedS === undefined ? {} : { printedS }),
    });
    if (ended === null) return null;
    await this.#raise(ended.id, ended.printerId);
    const mark = unseen || check;
    if (clears) await this.#settleRun(ended, 'good', null, mark ? 'check_rejects' : null);
    else if (mark) await this.markForCheck(ended);
    // A time that ended changes its version's time from history for the prints still under way.
    if (ended.printedS !== null) this.refreshPrintTimes();
    return ended;
  }

  /**
   * Counts the nozzle targets of the printer's open run while it prints or is paused, starting from
   * what was written for it, so a restart goes on from there (R26). A count whose run ended, or
   * gave way to another, is written once more and dropped.
   */
  async #countHeld(printerId: string, run: PrintRun | null): Promise<void> {
    const held = this.#held.get(printerId);
    const live = run !== null && (run.state === 'printing' || run.state === 'paused');
    if (live && held?.runId === run.id) return;
    if (held !== undefined) {
      this.#held.delete(printerId);
      await this.#deps.runs.setNozzleTargets(held.runId, held.count.counts);
    }
    if (live) {
      this.#held.set(printerId, { runId: run.id, count: new HeldTargets(run.nozzleTargets) });
    }
  }

  /** Writes how long the run held its nozzle targets, as the job pauses or ends (R26). */
  async #writeHeld(printerId: string, runId: string): Promise<void> {
    const held = this.#held.get(printerId);
    if (held?.runId !== runId) return;
    await this.#deps.runs.setNozzleTargets(runId, held.count.counts);
  }

  /**
   * Tells the farm the print time from history of the version the printer's open run prints, so the
   * time left of the print counts with it (spec 4.2.4); null without an open run. The version is read
   * once per run. Not awaited: the farm notes it on the printer's own queue, where a snapshot may be
   * waiting for this tracker to say what a pause loads (`#changeNotice`).
   */
  async #notePrintTime(printerId: string, run: PrintRun | null): Promise<void> {
    const { farm, plates } = this.#deps;
    const note = (printTimeS: number | null) =>
      void farm
        .notePrintTime(printerId, printTimeS)
        .catch((error: unknown) => this.#deps.onHookError(error, TAP));
    if (run === null) {
      if (this.#printTimeRuns.delete(printerId)) note(null);
      return;
    }
    if (this.#printTimeRuns.get(printerId) === run.id) return;
    this.#printTimeRuns.set(printerId, run.id);
    const version = run.versionId === null ? null : await plates.version(run.versionId);
    note(version?.historyS ?? null);
  }

  /**
   * Keeps the objects the printer was told to skip on the run, while it prints or is paused and once
   * more when it ends (M2c R8).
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
    await this.#deps.runs.setExcluded(run.id, names);
    await this.#raise(run.id, run.printerId);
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
    const { connection, klippy, job } = view.snapshot;
    if (connection !== 'online' || klippy !== 'ready' || job.filename === null) return;
    if (job.state !== 'printing' && job.state !== 'paused') return;
    // The job a run was closed from the history for, shown again by a farm that keeps what it last
    // saw while a service file runs, is the print that ended, not a new one.
    const key = JSON.stringify(job);
    if (this.#ignored.get(view.id) === key) return;
    this.#ignored.delete(view.id);
    const heard = this.#heard.get(view.id) ?? null;
    this.#heard.delete(view.id);
    await this.adoptJob(
      view,
      { path: job.filename, state: job.state, at: this.#deps.clock.now() },
      heard,
    );
  }

  /**
   * Makes a run of a print the manager did not start (spec 4.4): of the version whose file it is, or
   * that it announced (`heard`), else of a file unknown; it has no allocation. A job that ended
   * already (from the printer's history) makes a run that has ended, at its own times. Raises
   * `externalPrintAdopted`; answers null when the printer has an open run.
   */
  async adoptJob(
    view: PrinterView,
    job: {
      path: string;
      state: 'printing' | 'paused';
      at: Date;
      jobId?: string;
      ended?: JobEnd;
    },
    heard: string | null = null,
  ): Promise<PrintRun | null> {
    const { runs, plates, hooks, onHookError } = this.#deps;
    const recorded = await this.#recordedFile(view.id, job.path);
    const versionId = recorded?.versionId ?? heard;
    const version = versionId === null ? null : await plates.version(versionId);
    // A file of a one-off upload holds no version; a version that is known wins.
    const uploadId = version === null ? (recorded?.uploadId ?? null) : null;
    const upload = uploadId === null ? null : await this.#deps.uploads.get(uploadId);
    const read = upload === null ? version : await oneOffReading(this.#deps, upload);
    // The spool loaded now is not the one a past job used. A file unknown says nothing of its heads.
    const slots =
      job.ended !== undefined
        ? loadedSlots(null, read?.slots.length ?? 1)
        : read === null
          ? loadedSlots(view.spool, 1)
          : slotsAsLoaded(view, read);
    const passes = this.#passesFound(version?.repeat ?? null, job.at, job.ended);
    try {
      const made: PrintRun[] = [];
      for (const pass of passes) {
        const { loop } = pass;
        const run = await runs.create({
          printerId: view.id,
          printerName: view.name,
          versionId: version?.id ?? null,
          uploadId,
          source: version === null && uploadId === null ? 'external' : 'printer',
          startedBy: null,
          startedVia: 'printer',
          path: job.path,
          state: job.state,
          yields: version?.yields ?? {},
          allocation: [],
          slots,
          overrides: { block: null, overBudget: false },
          at: pass.at,
          ...(job.jobId === undefined ? {} : { jobId: job.jobId }),
          ...(pass.ended === undefined ? {} : { ended: pass.ended }),
          ...(loop === undefined
            ? {}
            : { loop: made[0] === undefined ? loop : { ...loop, id: made[0].id } }),
        });
        made.push(run);
        await this.#raise(run.id, view.id);
      }
      const run = made.at(-1);
      if (run === undefined) return null;
      if (job.ended === undefined) this.#noteFirstSpool(run, view);
      // The file went on by itself after each pass but the last, so nobody clears those.
      for (const pass of made.slice(0, -1)) await this.settleRecovered(pass);
      await callSafely(
        hooks.externalPrintAdopted,
        { runId: run.id, printerId: view.id },
        onHookError,
      );
      return run;
    } catch (error) {
      if (!(error instanceof OpenRunError)) throw error;
      return null;
    }
  }

  /**
   * The runs a print the manager did not start becomes: one, or for a file that repeats its plate,
   * found after its end, one for each pass by the filament of the job (repeated G-code design 5.5).
   */
  #passesFound(
    repeat: FileRepeat | null,
    at: Date,
    end: JobEnd | undefined,
  ): Array<Pick<NewRun, 'at' | 'ended' | 'loop'>> {
    const mark = { markMm: 0, markS: 0 };
    const ended = (from: JobEnd, printedS: number | null) => ({
      outcome: from.outcome,
      ...(from.reason === undefined ? {} : { reason: from.reason }),
      at: from.at,
      ...(from.outcome === 'complete' && from.unsure !== true && printedS !== null
        ? { printedS }
        : {}),
    });
    if (repeat === null)
      return [{ at, ...(end === undefined ? {} : { ended: ended(end, end.jobS) }) }];
    if (end === undefined) return [{ at, loop: { pass: 1, ...mark } }];
    const { missed, whole } = new PassWatch(repeat, mark).finish(
      end.outcome,
      end.filamentMm,
      passesLeft(repeat, 1),
    );
    const passMm = repeat.filamentMm ?? 0;
    const passes = whole || missed === 0 ? missed + 1 : (end.filamentMm ?? 0) / passMm;
    const passMs = (end.at.getTime() - at.getTime()) / passes;
    const passS = end.jobS === null ? null : end.jobS / passes;
    return Array.from({ length: missed + 1 }, (_, i) => ({
      at: new Date(at.getTime() + i * passMs),
      ended: ended(
        i < missed
          ? { ...end, outcome: 'complete', at: new Date(at.getTime() + (i + 1) * passMs) }
          : { ...end, outcome: whole ? 'complete' : end.outcome },
        passS === null ? null : Math.round(passS),
      ),
      loop: { pass: i + 1, markMm: i * passMm, markS: i * (passS ?? 0) },
    }));
  }

  /**
   * Ends an open run with what the printer's history says of its job: at the job's end, with its
   * outcome and how long it printed, its job id kept. `live` is the printer when the job is the one it shows now: the objects
   * it skipped are then read and kept, as when the end is seen. `listRead` says whether they were.
   * A run that has ended meanwhile answers null.
   */
  async endFromHistory(
    run: PrintRun,
    end: JobEnd & { jobId: string },
    live: PrinterView | null,
  ): Promise<{ run: PrintRun; listRead: boolean } | null> {
    const { runs } = this.#deps;
    if (run.jobId === null) await runs.setJobId(run.id, end.jobId);
    const listRead = live === null ? false : await this.keepExcluded(run, live);
    const ended = await this.#endRun(run, end, false);
    return ended === null ? null : { run: ended, listRead };
  }

  /**
   * Reads the objects the printer skipped from the job it shows, when that is the run's job and it
   * has ended, and keeps them on the run (spec 4.4). Answers whether the printer had a list to read.
   */
  async keepExcluded(run: PrintRun, view: PrinterView): Promise<boolean> {
    const { job } = view.snapshot;
    // Only the finished job of this very file speaks for the run; one that still shows as printing
    // is what the farm last saw while something else ran, and its list is not the print's end.
    const read =
      job.filename === run.path &&
      (job.state === 'complete' || job.state === 'cancelled' || job.state === 'error') &&
      job.excludedObjects !== null;
    if (read) await this.#storeExcluded(run, job, true);
    return read;
  }

  /** A start nobody knew the outcome of is found to have begun: the run prints from the job's start. */
  async startedFromHistory(run: PrintRun, at: Date): Promise<void> {
    const moved = await this.#deps.runs.setState(run.id, 'printing', at);
    if (moved !== null) await this.#raise(run.id, run.printerId);
  }

  /**
   * A start nobody knew the outcome of is found not to have begun: the run ends with no parts and the
   * reason a person gives with "It did not start" (M2b plan R11). Its orders hear of it, since the
   * parts are wanted again.
   */
  async endUnstarted(run: PrintRun): Promise<void> {
    const { runs, clock } = this.#deps;
    const ended = await runs.setState(run.id, 'ended', clock.now(), {
      outcome: 'error',
      reason: 'it did not start',
    });
    if (ended === null) return;
    await this.#raise(run.id, run.printerId);
  }

  /**
   * Remembers that the job the printer shows now is no new print: the run of it was closed from the
   * history while the farm still shows what it last saw (a service file ran meanwhile).
   */
  ignoreJob(printerId: string, job: JobSnapshot): void {
    this.#ignored.set(printerId, JSON.stringify(job));
  }

  /**
   * Marks an ended run that has not settled with "check rejects": its end was not seen, so the
   * objects the printer skipped may be lost. A person's clear that says what the rejects are removes
   * the mark; a plain one keeps it. A run that lands nothing has nothing to check.
   */
  async markForCheck(run: PrintRun): Promise<void> {
    if (run.details !== null || run.outcome !== 'complete') return;
    if (madeLines(run).length === 0) return;
    await this.#deps.runs.setDetails(run.id, 'check_rejects');
    await this.#raise(run.id, run.printerId);
  }

  /** The plate of this run was cleared by a later print: its parts land as good (spec 9.2). */
  settleEnded(run: PrintRun): Promise<void> {
    return this.#settleRun(run, 'good', null);
  }

  /**
   * The plate of a run the manager did not see end was cleared since: its parts land as good and
   * the run carries "check rejects" (spec 8.1), since nobody said what came out well.
   */
  settleRecovered(run: PrintRun): Promise<void> {
    return this.#settleRun(run, 'good', null, 'check_rejects');
  }

  /**
   * A run whose outcome nobody can tell: it settles as if a person said some parts were rejected
   * and not how many. Its parts wait as running work until the numbers come.
   */
  settleUnknown(run: PrintRun): Promise<void> {
    return this.#settleRun(run, 'some_rejected', null);
  }

  /**
   * What the manager recorded of a file on this printer, while it has the same size and time: the
   * version it holds, or the one-off upload it holds (plain printing 6.2).
   */
  async #recordedFile(
    printerId: string,
    path: string,
  ): Promise<{ versionId: string | null; uploadId: string | null } | null> {
    const { farm, printerFiles } = this.#deps;
    const records = await printerFiles.forPrinter(printerId);
    const record = records.find((file) => file.path === path);
    if (record === undefined || (record.versionId === null && record.uploadId == null)) return null;
    const slash = path.lastIndexOf('/');
    const entries = await farm
      .adapter(printerId)
      ?.gcodeDirectory?.(slash === -1 ? '' : path.slice(0, slash))
      .catch(() => undefined);
    const entry = entries?.find((candidate) => candidate.path === path);
    const same =
      entry?.sizeBytes === record.sizeBytes &&
      entry?.modifiedAt.getTime() === record.modifiedAt.getTime();
    return same ? { versionId: record.versionId, uploadId: record.uploadId ?? null } : null;
  }

  /** A print said which version it is: a renamed copy is known by this alone (spec 4.4). */
  async #announced(printerId: string, versionId: string): Promise<void> {
    const { runs, plates, farm } = this.#deps;
    const run = await runs.open(printerId);
    if (run === null) {
      this.#heard.set(printerId, versionId);
      return;
    }
    if (run.source !== 'external' || run.versionId !== null) return;
    const version = await plates.version(versionId);
    if (version === null) return;
    const view = farm.view(printerId);
    const perTool = view !== null && (view.tools ?? []).length > 0;
    await runs.identify(run.id, version, perTool ? slotsAsLoaded(view, version) : undefined);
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
   * Keeps the spool that is active as a run begins, for `#recordSpool` to tell a change from. The bed
   * may heat for minutes before the print, and the printer may print for a moment before its run is
   * followed: a spool changed by then is a change, not the spool the print began with.
   */
  #noteFirstSpool(run: PrintRun, view: PrinterView): void {
    const { id, spool } = view;
    if (this.#activeSpools.get(id)?.runId === run.id) return;
    if (spool === null || spool.source !== 'spoolman' || spool.id === null) return;
    const head = headOfSpool(view);
    const ownHead = head === null ? {} : { ownHead: head };
    this.#activeSpools.set(id, { runId: run.id, spoolId: spool.id, head, ...ownHead });
  }

  /**
   * The active spool changing during the print is a change of the slot its head prints (spec 4.2). A
   * head coming back with the spool its slot has already is a tool change, which a macro may follow
   * with the active spool. On several tools the spools a person confirmed need not include the active
   * one, so only a change from the spool first seen, as the start began, counts. The spool of a head
   * the print does not use is none either, nor is one that no head of the printer has (untracked
   * filament per head design 2.5a).
   */
  async #recordSpool(run: PrintRun, view: PrinterView): Promise<void> {
    const { spool } = view;
    if (spool === null || spool.source !== 'spoolman' || run.slots.length === 0) return;
    if (spool.id === null) return;
    const head = headOfSpool(view);
    // A spool no head has is the old one a macro still names, made active by a tool change.
    if (head === null && (view.tools ?? []).length > 0) return;
    const read = head === null && run.slots.length < 2 ? null : await this.#readingOf(run);
    const heads = head === null || read === null ? [] : headsForSlots(view, read.slots);
    const own = heads.find(({ tool }) => tool === head);
    if (heads.length > 0 && own === undefined) return;
    const printerId = view.id;
    const last = this.#activeSpools.get(printerId);
    const seen = last?.runId === run.id ? last : undefined;
    const ownHead = head === null || read !== null ? undefined : this.#ownHead(run, view, seen);
    this.#activeSpools.set(printerId, {
      runId: run.id,
      spoolId: spool.id,
      head,
      ...(ownHead === undefined ? {} : { ownHead }),
    });
    if (ownHead !== undefined && ownHead !== head) return;
    const same = seen === undefined || (seen.spoolId === spool.id && seen.head === head);
    if (read !== null && isToolRun(read) && same) return;
    // Without heads nothing says whose spool is active, so one that any slot has is a tool change.
    const printed = own?.slots.map((one) => one.slot) ?? run.slots.map((one) => one.slot);
    const slots = run.slots.filter((one) => printed.includes(one.slot));
    if (currentSpools({ ...run, slots }).includes(spool.id)) return;
    if (run.overrides.replacedSpools?.includes(spool.id) === true) return;
    const [only = 0, ...more] = printed;
    await this.#deps.runs.recordSpoolChange(run.id, {
      slot:
        read === null || more.length === 0
          ? only
          : printingSlot(run, read, view.snapshot.activeTool),
      at: this.#deps.clock.now(),
      spoolId: spool.id,
      filamentId: spool.filamentId,
      manual: null,
    });
    await this.#raise(run.id, view.id);
  }

  /**
   * What the farm knows of the run's file: its version, or a one-off file's reading, which follows
   * no filament changes; null for a file unknown.
   */
  async #readingOf(
    run: PrintRun,
  ): Promise<(PlateVersion & Pick<PauseChangePlan, 'pauseChanges'>) | null> {
    if (run.versionId !== null) return this.#deps.plates.version(run.versionId);
    const upload = run.uploadId == null ? null : await this.#deps.uploads.get(run.uploadId);
    if (upload === null) return null;
    return { ...(await oneOffReading(this.#deps, upload)), pauseChanges: [] };
  }

  /**
   * The head whose spool the one slot of a file unknown stands for: the one the print began on. The
   * other heads may print too, but the run has no slot for them. After a restart of the manager it is
   * the head that holds the slot's spool, or, when none does, the one the active spool is on.
   */
  #ownHead(run: PrintRun, view: PrinterView, seen: SeenSpool | undefined): number | undefined {
    if (seen?.ownHead !== undefined) return seen.ownHead;
    const [current] = currentSpools(run);
    const holder = view.tools?.find(({ spool }) => current !== undefined && spool?.id === current);
    return holder?.tool ?? headOfSpool(view) ?? undefined;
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
    rejectReasonId: string | null = null,
  ): Promise<void> {
    const { runs } = this.#deps;
    const onPlate = runId ?? (await runs.waitingRun(printerId))?.id ?? null;
    for (const run of await runs.unsettled(printerId)) {
      if (run.id === onPlate) await this.#settleRun(run, outcome, by, null, rejectReasonId);
      else await this.#settleRun(run, 'good', by);
    }
  }

  /** What a run settles with by what is said of its plate, and whether it delivered anything. */
  async #settlementOf(
    run: PrintRun,
    outcome: ClearOutcome,
    mark: RunDetails | null,
    trx: SettleTransaction,
  ): Promise<{ rejects: Record<string, number>; details: RunDetails | null; delivered: boolean }> {
    const delivered = run.outcome === 'complete';
    const lines = delivered ? madeLines(run) : [];
    // Before the settle the printer's exclusions live only in `excluded_objects`.
    const excluded = (await this.#deps.runs.excludedParts([run], trx)).get(run.id) ?? {};
    const known = { ...run.rejects };
    for (const [partId, count] of Object.entries(excluded)) {
      known[partId] = (known[partId] ?? 0) + count;
    }
    const { rejects, details: said } = settlement(lines, outcome, known, excluded);
    // A mark that waits for numbers wins; else the mark asked for; else one the run carries stays
    // through a plain clear and goes when a person said what the rejects are.
    const keeps = outcome === 'good' || outcome === 'repeat';
    const carried = keeps && run.details === 'check_rejects' ? 'check_rejects' : null;
    const details = said ?? (lines.length === 0 ? null : (mark ?? carried));
    return { rejects, details, delivered };
  }

  /**
   * Keeps the run's rejects and mark and marks it settled, all in one transaction (M2c R7); a run
   * that settled meanwhile is left alone. What the run holds is read after its row is locked, so a
   * bind that committed since the caller's read (its parts and rejects) counts. A cancelled or
   * failed run delivered nothing: it settles with no rejects.
   */
  async #settleRun(
    first: PrintRun,
    outcome: ClearOutcome,
    by: string | null,
    mark: RunDetails | null = null,
    rejectReasonId: string | null = null,
  ): Promise<void> {
    const { runs, clock, onHookError } = this.#deps;
    let run = first;
    let details: RunDetails | null = null;
    const settled = await runs.settleFrom(first.id, clock.now(), async (locked, trx) => {
      run = locked;
      const { delivered, ...said } = await this.#settlementOf(run, outcome, mark, trx);
      details = said.details;
      if (!delivered) return {};
      const rejected = Object.keys(said.rejects).length > 0 || details === 'needs_details';
      return {
        ...said,
        ...(rejectReasonId === null || !rejected ? {} : { rejectReasonId }),
      };
    });
    if (!settled) return;
    // Each run that waits for numbers has a notification of its own, which a chat answers for that
    // run (owner, 02.12); entering the numbers closes it. The people who see the "Needs details"
    // list (spec 6.2c) have it in the app; the person who cleared hears of it in their chat, and
    // with nobody known, all of those people do (notifications design section 9).
    if (details === 'needs_details' && run.printerId !== null) {
      try {
        const recipientIds = (await this.#deps.accounts.listUsers())
          .filter((user) => user.permissions.includes('rejects.view'))
          .map((user) => user.id);
        await this.#deps.farm.announce(
          'run_needs_details',
          null,
          { recipientIds, toGroupChats: true },
          {
            printer: { id: run.printerId, name: run.printerName },
            actorId: by,
            runId: run.id,
          },
        );
      } catch (error) {
        onHookError(error, TAP);
      }
    }
    await this.#raise(run.id, run.printerId);
  }
}
