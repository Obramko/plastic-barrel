import {
  type Clock,
  clearsPlate,
  endsRepeats,
  type FarmRuntime,
  type FileRepeat,
  type JobSnapshot,
  lastToEnd,
  PassWatch,
  type PrinterView,
  type PrintRun,
  passesLeft,
  passShare,
  QueueRuleError,
  type RunDetails,
  type RunLoop,
  type RunOutcome,
  rowNeedsPlate,
} from '@plastic-barrel/core';
import type {
  NextPass,
  PlateRepository,
  PrintRunRepository,
  QueueRepository,
  RunSettlement,
} from '@plastic-barrel/db';
import type { TrackerLog } from './run-tracker.ts';

/** How long before a pass ends it is decided whether another one follows (repeated G-code design 5.4). */
export const DECIDE_AHEAD_S = 120;

/** The queue row a pass prints for; null for none. */
export type PassRow = NextPass['row'];

/** A pass that is about to end while the file could print another one. */
export interface EndingPass {
  printerId: string;
  runId: string;
  /** The loop's id, the same for all its passes. */
  loopId: string;
  versionId: string;
  rowId: string | null;
  /** How many passes may follow this one; null for a file without an end. */
  passesLeft: number | null;
  /** The scheduler started the file, so it decides about the next pass. */
  auto: boolean;
  /** A person started the file for a queue row, so it ends with that row; see `rowId`. */
  forRow: boolean;
  /** The printer got other filament during this pass, so nobody confirmed the next one with it. */
  refilled: boolean;
}

/** The loop a printer prints now, as the forecast goes on from it. */
export interface LoopUnderWay {
  id: string;
  plateId: string;
  versionId: string;
  pass: number;
  /** How many passes may follow this one; null for a file without an end. */
  passesLeft: number | null;
  auto: boolean;
  /** The row a person started it for, while it prints for that row. */
  rowId: string | null;
}

/** How a job ended, in the printer's own numbers for all of the job. */
export interface JobEnd {
  outcome: RunOutcome;
  reason?: string;
  at: Date;
  /** How long the job printed, in seconds; null when unknown. */
  jobS: number | null;
  filamentMm: number | null;
  /** The printer did not say that the job completed, so its time and its plate tell nothing. */
  unsure?: boolean;
}

/** How the run of the last pass ends. */
export interface PassEnd {
  run: PrintRun;
  outcome: RunOutcome;
  reason?: string;
  printedS?: number;
  /** Some of it was worked out and not seen, so a person should check the rejects. */
  check: boolean;
  /** The code of the plate took the parts off, so nobody clears it. */
  clears: boolean;
}

export interface RunLoopsDeps {
  farm: FarmRuntime;
  runs: PrintRunRepository;
  plates: PlateRepository;
  queues: Pick<QueueRepository, 'row'>;
  clock: Clock;
  log: TrackerLog;
  onError: (error: unknown) => void;
  /** Runs work on the printer's own line, after what came before it. */
  enqueue(printerId: string, work: () => Promise<void>): Promise<void>;
  /** What a run settles with when every part it did not lose is good, read inside a transaction. */
  settlement(
    run: PrintRun,
    mark: RunDetails | null,
    trx: Parameters<NextPass['settle']>[1],
  ): Promise<RunSettlement>;
  /** A pass ended and settled, and the next one opened. */
  stepped(ended: PrintRun, opened: PrintRun): Promise<void>;
}

interface Followed {
  /** The run of the pass under way. */
  run: PrintRun;
  repeat: FileRepeat;
  plateId: string;
  clears: boolean;
  watch: PassWatch;
  /** The passes the forecast sees in all; null while it says nothing. */
  planned: number | null;
  /** The passes of a file a person started, which nothing but its row ends sooner; null for others. */
  filePasses: number | null;
  /** The row decided for the pass after this one; null while nothing is decided. */
  next: { row: PassRow } | null;
  /** Whether the file is to end after a pass: asked for, or the command has gone to the printer. */
  stop: 'none' | 'asked' | 'sent';
  told: boolean;
  /** A pass of it printed for a queue row, which may be gone since. */
  forRow: boolean;
  /** Passes that ended and are not runs yet, with where the last of them ended; the oldest first. */
  due: PassesDue[];
  /** Work on `due` waits on the printer's line. */
  stepping: boolean;
}

interface PassesDue {
  count: number;
  at: Date;
  markMm: number;
  markS: number;
  check: boolean;
}

/** The number at `share` of the way from `from` to `to`. */
const between = (from: number, to: number, share: number) => from + (to - from) * share;

/**
 * Follows files that print their plate several times (repeated G-code design 5.2): each pass is a run
 * of its own, so when one ends its run settles and the next one opens. Belongs to `RunTracker`, on
 * whose line of work for the printer everything but `seen` runs.
 */
export class RunLoops {
  readonly #deps: RunLoopsDeps;
  readonly #followed = new Map<string, Followed>();

  constructor(deps: RunLoopsDeps) {
    this.#deps = deps;
  }

  /** Takes up the printer's open run when its file has a loop, and drops the one before it. */
  async follow(printerId: string, run: PrintRun | null): Promise<void> {
    const known = this.#followed.get(printerId);
    if (run !== null && run.state !== 'ended' && run.loop !== undefined) {
      if (known?.run.id === run.id) known.run = run;
      else {
        const followed = await this.#load(run);
        if (followed !== null) this.#followed.set(printerId, followed);
        else this.#followed.delete(printerId);
      }
    } else this.#followed.delete(printerId);
    if (known !== undefined || this.#followed.has(printerId)) this.#note(printerId);
  }

  /** Reads a snapshot; every one counts, so it runs at once and queues what it finds. */
  seen(view: PrinterView): void {
    const followed = this.#followed.get(view.id);
    if (followed === undefined) return;
    const { connection, klippy, job } = view.snapshot;
    if (connection !== 'online' || klippy !== 'ready') {
      followed.watch.gap();
      return;
    }
    if (job.filename !== followed.run.path) return;
    if (job.state !== 'printing' && job.state !== 'paused') return;
    const passes = followed.watch.seen({
      progress: job.progress,
      filamentMm: job.filamentUsedMm ?? null,
      printS: job.printDurationS,
    });
    if (passes !== null) {
      const { ended: count, estimated: check, markMm, markS } = passes;
      const sinceS = Math.max(0, (job.printDurationS ?? markS) - markS);
      const at = new Date(this.#deps.clock.now().getTime() - sinceS * 1000);
      followed.due.push({ count, at, markMm, markS, check });
    }
    if (followed.due.length === 0) this.#sendStop(view, followed);
    else if (!followed.stepping) {
      followed.stepping = true;
      void this.#deps.enqueue(view.id, async () => {
        try {
          if (this.#followed.get(view.id) !== followed) return;
          if (followed.stop === 'sent') await this.#tellGoesOn(followed);
          await this.#stepDue(followed);
          this.#note(view.id);
        } finally {
          followed.stepping = false;
        }
      });
    }
  }

  /**
   * What the run of a job that ended is to end with. Passes that ended unseen become runs first, so
   * the run answered may be a later one than the run given (repeated G-code design 5.5).
   */
  async finish(run: PrintRun, end: JobEnd): Promise<PassEnd> {
    const { outcome, reason, at, jobS, filamentMm, unsure = false } = end;
    const known = run.printerId === null ? undefined : this.#followed.get(run.printerId);
    const followed =
      run.loop === undefined ? null : known?.run.id === run.id ? known : await this.#load(run);
    if (followed === null) {
      const printed = outcome === 'complete' && !unsure && jobS !== null ? { printedS: jobS } : {};
      return {
        run,
        outcome,
        ...(reason === undefined ? {} : { reason }),
        ...printed,
        check: false,
        clears: false,
      };
    }
    await this.#stepDue(followed);
    const loop = followed.run.loop ?? { pass: 1, markMm: 0, markS: 0 };
    const { repeat } = followed;
    const found = followed.watch.finish(outcome, filamentMm, passesLeft(repeat, loop.pass));
    const passMm = repeat.filamentMm;
    if (found.missed > 0 && filamentMm !== null && passMm !== null) {
      const passes = found.whole ? found.missed + 1 : (filamentMm - loop.markMm) / passMm;
      const share = Math.min(1, found.missed / passes);
      const from = startOf(followed.run).getTime();
      followed.due.push({
        count: found.missed,
        at: new Date(between(from, Math.max(from, at.getTime()), share)),
        markMm: loop.markMm + found.missed * passMm,
        markS: jobS === null ? loop.markS : between(loop.markS, jobS, share),
        check: true,
      });
      try {
        await this.#stepDue(followed);
      } catch (error) {
        // Counted afresh from the pass that is open then.
        if (run.printerId !== null) this.#followed.delete(run.printerId);
        throw error;
      }
    }
    const last = followed.run;
    const printedS = jobS === null ? null : Math.round(jobS - (last.loop?.markS ?? 0));
    return {
      run: last,
      outcome: found.whole ? 'complete' : outcome,
      ...(reason === undefined || (found.whole && outcome !== 'complete') ? {} : { reason }),
      ...(found.whole && !unsure && printedS !== null && printedS > 0 ? { printedS } : {}),
      check: found.missed > 0 || found.uncounted,
      clears: outcome === 'complete' && !unsure && followed.clears,
    };
  }

  /**
   * The row the pass after this run prints for, null for none; the last answer before the pass ends
   * counts. Says nothing about a run that is no longer the pass under way.
   */
  nextRow(printerId: string, runId: string, row: PassRow): void {
    const followed = this.#followed.get(printerId);
    if (followed?.run.id === runId) followed.next = { row };
  }

  /** Has the file end after the pass under way, once the printer stands where it can be told. */
  endLoop(printerId: string, runId: string): void {
    const followed = this.#followed.get(printerId);
    if (followed?.run.id !== runId || followed.stop !== 'none') return;
    followed.stop = 'asked';
    this.#note(printerId);
    const view = this.#deps.farm.view(printerId);
    if (view !== null) this.#sendStop(view, followed);
  }

  /**
   * The pass of the printer that is to be decided about: another may follow it, and it ends within
   * `DECIDE_AHEAD_S`, or the last place where the printer can be told to end the file does.
   */
  ending(printerId: string): EndingPass | null {
    const followed = this.#followed.get(printerId);
    const { loop, versionId, rowId = null, state } = followed?.run ?? {};
    if (followed === undefined || loop === undefined || versionId == null) return null;
    const left = passesLeft(followed.repeat, loop.pass);
    if (followed.stop !== 'none' || left === 0 || state !== 'printing') return null;
    const view = this.#deps.farm.view(printerId);
    const remainingS = view?.passes?.remainingS ?? null;
    if (view === null || remainingS === null) return null;
    const tellable = tellableS(followed.repeat, loop, view.snapshot.job, remainingS);
    if (Math.min(remainingS, tellable) > DECIDE_AHEAD_S) return null;
    return {
      printerId,
      runId: followed.run.id,
      loopId: loop.id,
      versionId,
      rowId,
      passesLeft: left,
      auto: loop.auto,
      forRow: !loop.auto && followed.forRow,
      refilled: followed.run.spoolChanges.length > 0,
    };
  }

  /** Every pass that is about to end; see `ending`. */
  endings(): EndingPass[] {
    return [...this.#followed.keys()].flatMap((printerId) => this.ending(printerId) ?? []);
  }

  /** The loop the printer prints now, none left once it was told to end; null for no loop. */
  underWay(printerId: string): LoopUnderWay | null {
    const followed = this.#followed.get(printerId);
    const { loop, versionId } = followed?.run ?? {};
    if (followed === undefined || loop === undefined || versionId == null) return null;
    return {
      id: loop.id,
      plateId: followed.plateId,
      versionId,
      pass: loop.pass,
      passesLeft: followed.stop === 'none' ? passesLeft(followed.repeat, loop.pass) : 0,
      auto: loop.auto,
      rowId: loop.auto ? null : (followed.run.rowId ?? null),
    };
  }

  /** Whether the plate of the printer's loop clears itself. */
  clears(printerId: string): boolean {
    return this.#followed.get(printerId)?.clears === true;
  }

  /** How many passes the forecast sees in the loop, null when it sees no end. */
  notePlanned(printerId: string, loopId: string, planned: number | null): void {
    const followed = this.#followed.get(printerId);
    if (followed?.run.loop?.id !== loopId || followed.planned === planned) return;
    followed.planned = planned;
    this.#note(printerId);
  }

  /** Reads again whether the plate clears itself, for the printers that print it. */
  async plateChanged(plateId: string): Promise<void> {
    for (const [printerId, followed] of this.#followed) {
      if (followed.plateId !== plateId) continue;
      const plate = await this.#deps.plates.get(plateId);
      followed.clears = plate !== null && clearsPlate(plate, followed);
      if (this.#followed.get(printerId) === followed) this.#note(printerId);
    }
  }

  async #load(run: PrintRun): Promise<Followed | null> {
    const { plates, runs } = this.#deps;
    const version = run.versionId === null ? null : await plates.version(run.versionId);
    if (version?.repeat == null || run.loop === undefined) return null;
    const plate = await plates.get(version.plateId);
    // A later pass may have lost its row; the first one tells what the file was started for.
    const [first = run] = run.loop.pass === 1 ? [run] : await runs.ofLoop(run.loop.id);
    return {
      run,
      repeat: version.repeat,
      plateId: version.plateId,
      clears: plate !== null && clearsPlate(plate, version),
      watch: new PassWatch(version.repeat, run.loop),
      planned: null,
      filePasses: run.loop.auto ? null : version.repeat.passes,
      next: null,
      stop: 'none',
      told: false,
      forRow: first.rowId !== undefined,
      due: [],
      stepping: false,
    };
  }

  /**
   * Ends the pass under way and opens the next one for every pass that is due. What could not be
   * written stays due, for the next reading or the end of the print.
   */
  async #stepDue(followed: Followed): Promise<void> {
    const { runs, settlement, stepped } = this.#deps;
    for (let to = followed.due[0]; to !== undefined; to = followed.due[0]) {
      const { run } = followed;
      const { loop } = run;
      if (loop === undefined) return;
      const { check } = to;
      const share = 1 / to.count;
      const from = startOf(run).getTime();
      const markS = between(loop.markS, to.markS, share);
      const printedS = Math.round(markS - loop.markS);
      const done = await runs.nextPass(run, {
        at: new Date(between(from, Math.max(from, to.at.getTime()), share)),
        ...(printedS > 0 ? { printedS } : {}),
        loop: {
          id: loop.id,
          pass: loop.pass + 1,
          markMm: between(loop.markMm, to.markMm, share),
          markS,
        },
        row: await this.#rowAfter(followed),
        settle: (locked, trx) => settlement(locked, check ? 'check_rejects' : null, trx),
      });
      // The run ended meanwhile, as when a person cancelled it.
      if (done === null) {
        followed.due = [];
        return;
      }
      to.count -= 1;
      if (to.count === 0) followed.due.shift();
      followed.run = done.opened;
      followed.next = null;
      await stepped(done.ended, done.opened);
    }
  }

  /**
   * The row of the coming pass: the one decided, else the row of the pass before while it still needs
   * the plate. A row that is gone since is none. A loop that was to end prints for nobody.
   */
  async #rowAfter({ run, stop, next, plateId }: Followed): Promise<PassRow> {
    if (stop !== 'none') return null;
    const rowId = next === null ? run.rowId : next.row?.rowId;
    if (rowId === undefined) return null;
    try {
      const row = await this.#deps.queues.row(rowId);
      if (next !== null) return next.row;
      const takes = !row.done && row.plateIds.includes(plateId) && rowNeedsPlate(row.progress);
      return takes ? { rowId: row.id, orderId: row.orderId } : null;
    } catch (error) {
      if (error instanceof QueueRuleError && error.code === 'not_found') return null;
      throw error;
    }
  }

  #sendStop(view: PrinterView, followed: Followed): void {
    const { farm, log, enqueue } = this.#deps;
    const { job } = view.snapshot;
    if (followed.stop !== 'asked' || job.state !== 'printing') return;
    if (job.filename !== followed.run.path) return;
    if (!endsRepeats(followed.repeat, job.progress ?? 0)) return;
    followed.stop = 'sent';
    const send = async () => {
      const adapter = farm.adapter(view.id);
      if (adapter?.endRepeats === undefined) throw new Error('This printer cannot end repeats');
      await adapter.endRepeats();
    };
    // Klipper answers after the command it runs now, which may take long; the printer's work goes on.
    void send().catch((error: unknown) => {
      log.warn({ printerId: view.id, err: error }, 'The printer did not end the repeats');
      void enqueue(view.id, () => this.#tellGoesOn(followed));
    });
  }

  /** The printer goes on though the file was to end; people hear of it once for the loop. */
  async #tellGoesOn(followed: Followed): Promise<void> {
    const { printerId, printerName } = followed.run;
    if (followed.told || printerId === null) return;
    followed.told = true;
    await this.#deps.farm.announceOnce('repeats_go_on', { id: printerId, name: printerName });
  }

  /**
   * Tells the farm how the loop stands, for the view and for what the end of the job leaves on the
   * bed. Not awaited: the farm notes it on the printer's own queue, which may wait for the tracker.
   */
  #note(printerId: string): void {
    const { farm, onError } = this.#deps;
    const followed = this.#followed.get(printerId);
    const { loop, path } = followed?.run ?? {};
    const note =
      followed === undefined || loop === undefined || path == null
        ? null
        : {
            repeat: followed.repeat,
            path,
            clears: followed.clears,
            made: loop.pass - 1,
            planned:
              followed.stop !== 'none' ? loop.pass : (followed.planned ?? followed.filePasses),
            markS: loop.markS,
          };
    void farm.noteRepeat(printerId, note).catch(onError);
  }
}

/** When the pass of a run began. */
function startOf(run: PrintRun): Date {
  return run.reachedAt.printing ?? run.createdAt;
}

/**
 * How long the printer can still be told to end the file after this pass, in seconds, when that ends
 * before the pass does; infinite otherwise. The position is taken to move evenly over the pass.
 */
function tellableS(
  repeat: FileRepeat,
  loop: RunLoop,
  { progress, printDurationS }: JobSnapshot,
  remainingS: number,
): number {
  const last = passShare(repeat, lastToEnd(repeat));
  if (last === 1) return Number.POSITIVE_INFINITY;
  const passS = Math.max(0, (printDurationS ?? 0) - loop.markS) + remainingS;
  return passS * (last - passShare(repeat, progress ?? 0));
}
