import {
  type Clock,
  type FarmRuntime,
  type HistoryJob,
  type PrinterView,
  type PrintRun,
  serviceActionNamed,
} from '@plastic-barrel/core';
import type { PrintRunRepository } from '@plastic-barrel/db';
import type { JobEnd } from './run-loops.ts';
import type { RunTracker } from './run-tracker.ts';

/** How much earlier than a run's start a job of it may begin, since the clocks of the two differ. */
const MARGIN_MS = 60_000;

/**
 * How far before its sighting a print that the manager found already running may have begun. Its
 * run starts when it was seen, which is after the job began.
 */
const SIGHTED_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** How many of a printer's newest runs are read at first; more are read while the window needs them. */
const RECENT_RUNS = 20;

export interface ReconcilerDeps {
  farm: FarmRuntime;
  runs: PrintRunRepository;
  tracker: Pick<
    RunTracker,
    | 'enqueue'
    | 'onComeBack'
    | 'adoptJob'
    | 'endFromHistory'
    | 'startedFromHistory'
    | 'endUnstarted'
    | 'keepExcluded'
    | 'ignoreJob'
    | 'markForCheck'
    | 'settleEnded'
    | 'settleRecovered'
    | 'settleUnknown'
  >;
  clock: Clock;
  /** Switches off the heaters a start that did not begin turned on. */
  heatersOff: (printerId: string) => Promise<void>;
  /** The service files recorded on a printer, by path; a job of one is no print. */
  servicePaths: (printerId: string) => ReadonlyMap<string, unknown>;
  /** Whether a person's own file (not a service file) is recorded at a path; its name is no service job's. */
  ownFile: (printerId: string, path: string) => boolean;
  onHookError: (error: unknown, tap: string) => void;
}

/** How a job that ended is told to the run: its outcome and the reason, or "nobody can tell". */
type Ending = Pick<JobEnd, 'outcome' | 'reason' | 'unsure'> | 'unknown';

/** How a run ends whose job ended in a way nobody can tell. */
const UNKNOWN_END = {
  outcome: 'complete',
  reason: 'the printer did not say how it ended',
  unsure: true,
} as const;

/** A run the reconciliation closed, with the job that closed it. */
interface Closed {
  run: PrintRun;
  job: HistoryJob;
  ending: Ending;
  /** Whether a later job exists, so the plate of this one was cleared. */
  followed: boolean;
  /** Whether the printer's list of skipped objects was read after the print. */
  listRead: boolean;
}

function endOf(run: PrintRun): Date | null {
  return run.reachedAt.ended ?? null;
}

/**
 * Whether the job and the run are of one file and cover the same time. A run begins when its start
 * command was given (or the print was seen) and a job a little before that still counts.
 */
function overlaps(run: PrintRun, job: HistoryJob): boolean {
  if (run.path === null || run.path !== job.filename) return false;
  const lower = run.createdAt.getTime() - MARGIN_MS;
  const end = endOf(run);
  const jobEnd = (job.endedAt ?? job.startedAt).getTime();
  return jobEnd >= lower && (end === null || job.startedAt.getTime() <= end.getTime());
}

/**
 * Whether a job began at the run's start: an unclear start is told by the time of its command (a
 * little earlier counts), any other open run by the time it covers.
 */
function matches(run: PrintRun, job: HistoryJob): boolean {
  if (run.state !== 'unclear') return overlaps(run, job);
  const sent = run.reachedAt.starting ?? run.createdAt;
  return run.path === job.filename && job.startedAt.getTime() >= sent.getTime() - MARGIN_MS;
}

function isReady(view: PrinterView): boolean {
  return view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
}

/** A job's own numbers; the tracker keeps the time of a complete run only (main design 4.2.4). */
function numbersOf(job: HistoryJob): { jobS: number | null; filamentMm: number | null } {
  // A job whose end the history does not know has no time either.
  return {
    jobS: job.status === 'interrupted' ? null : job.printDurationS,
    filamentMm: job.filamentMm,
  };
}

/** What the history says of a job that is over, for a run that waits to be closed. */
function endingOf(job: HistoryJob): Ending {
  switch (job.status) {
    case 'completed':
      return { outcome: 'complete' };
    case 'cancelled':
      return { outcome: 'cancelled' };
    case 'error':
      return { outcome: 'error', reason: 'the printer reported an error' };
    case 'klippy_shutdown':
      return { outcome: 'error', reason: 'Klipper shut down during the print' };
    // The print did not finish either way; a print that was only cut off for the manager is
    // `interrupted`, which is not a failure and is told apart below.
    case 'klippy_disconnect':
      return { outcome: 'error', reason: 'Klipper disconnected during the print' };
    case 'server_exit':
      return { outcome: 'error', reason: 'Moonraker exited during the print' };
    default:
      return 'unknown';
  }
}

/**
 * Brings the manager's runs in line with a printer's own job history (M2c spec 8.3, main design
 * {4.7.2}): when a printer comes back, and for each printer when the manager starts. There is no
 * timer. It runs on the tracker's line of work for the printer, before the tracker follows the
 * printer's live state, so a run whose end was missed ends with the job's real outcome and time.
 *
 * What it does with the jobs since the oldest open run (or the newest ended one):
 * - a job of the open run that ended closes it: completed is complete, cancelled is cancelled, an
 *   error, a shutdown or a disconnect of Klipper and an exit of Moonraker are failures; a status
 *   nobody knows ends the run complete and settled as waiting for numbers (no parts land, none are
 *   written off); `interrupted` is no failure (Moonraker restarted while Klipper went on, main
 *   design {4.7.5}) so it decides nothing unless another job followed it; a job still running
 *   leaves the run as it is;
 * - a job the manager has no run for becomes a run that has ended, as a print found running does;
 * - a job that another job followed had its plate cleared, so its run settles and its parts land
 *   with "check rejects" (spec 8.1); the last job's plate waits for a clear. If the manager did not
 *   see the end and could not read the objects the printer skipped, the last one carries the mark
 *   too, since the list may be gone;
 * - jobs of service files are no prints and are left out.
 * It never touches a printer's needs-check latch.
 */
export class Reconciler {
  readonly #deps: ReconcilerDeps;

  constructor(deps: ReconcilerDeps) {
    this.#deps = deps;
  }

  /** Reconciles every printer that comes back, and at its first sight when the tracker starts. */
  start(): void {
    this.#deps.tracker.onComeBack((printerId) => this.#reconcile(printerId));
  }

  /** Reconciles one printer now, on its line of work, after what was queued before. */
  reconcile(printerId: string): Promise<void> {
    return this.#deps.tracker.enqueue(printerId, () => this.#reconcile(printerId));
  }

  async #reconcile(printerId: string): Promise<void> {
    const { farm, runs, tracker, clock, servicePaths, ownFile } = this.#deps;
    const view = farm.view(printerId);
    const adapter = farm.adapter(printerId);
    if (view === null || adapter === null || !isReady(view)) return;
    if (adapter.jobsSince === undefined) return;
    const open = await runs.open(printerId);
    const newest = (await runs.list({ printerId, limit: RECENT_RUNS })).filter(
      (run) => run.id !== open?.id,
    );
    const newestEnded = newest.find((run) => run.state === 'ended');
    const afterEnded =
      newestEnded === undefined
        ? null
        : new Date((endOf(newestEnded) ?? newestEnded.createdAt).getTime() - MARGIN_MS);
    let since: Date;
    if (open !== null) {
      // The passes of a repeated file are one job, which began with the first of them.
      const passes = open.loop === undefined ? [] : await runs.ofLoop(open.loop.id);
      const began = passes[0]?.createdAt ?? open.createdAt;
      if (open.source === 'manager') {
        since = new Date(began.getTime() - MARGIN_MS);
      } else {
        // Found already printing: the job began before the sighting, but after the run before it.
        since = new Date(began.getTime() - SIGHTED_LOOKBACK_MS);
        if (afterEnded !== null && afterEnded > since) since = afterEnded;
      }
    } else if (afterEnded !== null) {
      since = afterEnded;
    } else {
      return;
    }
    const found = await adapter.jobsSince(since);
    if (found === null) return;
    // Every run of the printer the window reaches, however many, claims its own jobs.
    const recent = await this.#runsFrom(printerId, since, open?.id);

    const paths = servicePaths(printerId);
    const byId = new Map<string, HistoryJob>();
    for (const job of found) byId.set(job.jobId, job);
    const isService = (job: HistoryJob) =>
      paths.has(job.filename) ||
      (serviceActionNamed(job.filename) !== undefined && !ownFile(printerId, job.filename));
    const real = [...byId.values()]
      .filter((job) => !isService(job))
      .sort(
        (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.jobId.localeCompare(b.jobId),
      );
    const services = [...byId.values()].filter(isService);
    const followed = (job: HistoryJob) =>
      real.some((other) => other !== job && other.startedAt.getTime() > job.startedAt.getTime());
    // A service file that ran after a job means a person was at the printer, and the printer's own
    // state is no longer the job's.
    const serviceAfter = (job: HistoryJob) =>
      services.some((service) => service.startedAt.getTime() > job.startedAt.getTime());

    // Jobs that belong to runs the manager has already: they are not new.
    const claimed = new Set<string>();
    for (const run of recent) {
      // The job of the passes before the open one is the open run's.
      if (run.loop !== undefined && run.loop.id === open?.loop?.id) continue;
      for (const job of real) {
        if (run.jobId === job.jobId || overlaps(run, job)) claimed.add(job.jobId);
      }
    }
    const openJob =
      open === null
        ? undefined
        : (real.find((job) => job.jobId === open.jobId) ??
          real.find((job) => !claimed.has(job.jobId) && matches(open, job)));
    if (openJob !== undefined) claimed.add(openJob.jobId);

    const closed: Closed[] = [];
    for (const job of real) {
      const last = !followed(job);
      const later = serviceAfter(job);
      const live = last && !later && view.snapshot.job.filename === job.filename ? view : null;
      if (job === openJob && open !== null) {
        // A start that has not reached the printer yet is the printer's to report.
        if (open.state !== 'printing' && open.state !== 'paused' && open.state !== 'unclear') {
          continue;
        }
        const ending = this.#endingFor(job, !last, later);
        if (ending === null) {
          if (open.jobId === null) await runs.setJobId(open.id, job.jobId);
          // The job exists, so the start did reach the printer.
          if (open.state === 'unclear') await tracker.startedFromHistory(open, job.startedAt);
          continue;
        }
        const result = await tracker.endFromHistory(
          open,
          {
            ...(ending === 'unknown' ? UNKNOWN_END : ending),
            at: job.endedAt ?? clock.now(),
            jobId: job.jobId,
            ...numbersOf(job),
          },
          live,
        );
        if (result !== null) {
          closed.push({ run: result.run, job, ending, followed: !last, listRead: result.listRead });
        }
        continue;
      }
      if (claimed.has(job.jobId)) continue;
      const ending = this.#endingFor(job, !last, later);
      if (ending === null) continue;
      const adopted = await tracker.adoptJob(view, {
        path: job.filename,
        state: 'printing',
        at: job.startedAt,
        jobId: job.jobId,
        ended: {
          ...(ending === 'unknown' ? UNKNOWN_END : ending),
          at: job.endedAt ?? clock.now(),
          ...numbersOf(job),
        },
      });
      if (adopted === null) continue;
      const listRead = live === null ? false : await tracker.keepExcluded(adopted, live);
      closed.push({ run: adopted, job, ending, followed: !last, listRead });
    }
    if (open?.state === 'unclear' && openJob === undefined) await this.#unstarted(open, view);
    if (closed.length === 0) return;

    // The printer may still show the print that ended (a service file ran meanwhile, and the farm
    // keeps what it last saw): that is no new print for the tracker to adopt.
    const shown = view.snapshot.job;
    const running = real.some(
      (job) => job.status === 'in_progress' && job.filename === shown.filename,
    );
    if (
      (shown.state === 'printing' || shown.state === 'paused') &&
      closed.some(({ run }) => run.path === shown.filename) &&
      !running
    ) {
      tracker.ignoreJob(printerId, shown);
    }

    await this.#settle(printerId, closed);
  }

  /**
   * A start whose command may or may not have reached the printer (spec 8.2): with no job of its
   * file since the command and a printer that stands idle, it did not start. A printer that prints
   * (its file or another) is left to its live state.
   */
  async #unstarted(run: PrintRun, view: PrinterView): Promise<void> {
    const idle = ['standby', 'complete', 'cancelled', 'error'].includes(view.snapshot.job.state);
    if (!idle || run.printerId === null) return;
    try {
      await this.#deps.heatersOff(run.printerId);
    } catch (error) {
      // The heaters are a courtesy; the answer for the run does not wait for them.
      this.#deps.onHookError(error, 'reconciler');
    }
    await this.#deps.tracker.endUnstarted(run);
  }

  /**
   * How a job that has a run ends it; null when the job leaves the run as it is. A job still
   * running does; so does an `interrupted` one that nothing followed, since Klipper may go on with
   * the print and the printer's own state says how it ends. `followed` tells that another print
   * began after this one, `serviceLater` that a service file ran after it.
   */
  #endingFor(job: HistoryJob, followed: boolean, serviceLater: boolean): Ending | null {
    if (job.status === 'in_progress') return null;
    if (job.status === 'interrupted') {
      if (followed) return 'unknown';
      // Only a service file came after: a person was at the printer and the print was over. The
      // plate waits to be cleared and the rejects are for a person to check.
      if (serviceLater)
        return {
          outcome: 'complete',
          reason: 'Moonraker restarted during the print',
          unsure: true,
        };
      return null;
    }
    return endingOf(job);
  }

  /**
   * The runs of the printer from `since` on, however many there are, newest first: a run that
   * began earlier but was still going then is included. The runs read first are doubled in
   * number until the oldest is from before the window.
   */
  async #runsFrom(printerId: string, since: Date, except: string | undefined): Promise<PrintRun[]> {
    let limit = RECENT_RUNS;
    for (;;) {
      const read = await this.#deps.runs.list({ printerId, limit });
      const oldest = read.at(-1);
      if (read.length < limit || oldest === undefined || oldest.createdAt < since) {
        return read.filter((run) => run.id !== except);
      }
      limit *= 4;
    }
  }

  /** Settles what the plates of the closed runs say: the older ones, the followed ones, the unknown. */
  async #settle(printerId: string, closed: Closed[]): Promise<void> {
    const { runs, tracker } = this.#deps;
    const byRun = new Map(closed.map((entry) => [entry.run.id, entry]));
    const newest = Math.max(...closed.map(({ run }) => run.createdAt.getTime()));
    for (const unsettled of await runs.unsettled(printerId)) {
      const entry = byRun.get(unsettled.id);
      if (entry === undefined) {
        // A run the manager saw end, whose plate a print found afterwards has cleared.
        if (unsettled.createdAt.getTime() < newest) await tracker.settleEnded(unsettled);
        continue;
      }
      if (entry.ending === 'unknown') await tracker.settleUnknown(unsettled);
      else if (entry.followed) await tracker.settleRecovered(unsettled);
      else if (!entry.listRead) await tracker.markForCheck(unsettled);
    }
  }
}
