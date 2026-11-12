import type { FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { PrintRunRepository, SystemStateRepository } from '@plastic-barrel/db';
import type { RunTracker } from './run-tracker.ts';

const TAP = 'print-time-backfill';

/**
 * How long before its run a job may have begun: a print the manager found running became a run when
 * it was seen, after the job began.
 */
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

export interface PrintTimeBackfillDeps {
  farm: FarmRuntime;
  runs: PrintRunRepository;
  system: SystemStateRepository;
  onHookError: (error: unknown, tap: string) => void;
}

function isReady(view: PrinterView): boolean {
  return view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
}

/**
 * Reads back, once per printer, how long its complete runs printed when they ended before the
 * manager kept that (main design 4.2.4): Moonraker's `print_duration` of each run's job, found by job
 * id in the printer's own history. It only reads the printer. A printer that is away, or whose
 * history cannot be read, is tried again when it comes back; a job the printer no longer has, or one
 * that did not complete, leaves its run without a time. Once a printer has answered it is not read
 * again, and a run that has a time is never changed, so another pass changes nothing.
 */
export class PrintTimeBackfill {
  readonly #deps: PrintTimeBackfillDeps;
  #tracker: Pick<RunTracker, 'refreshPrintTimes'> | null = null;

  constructor(deps: PrintTimeBackfillDeps) {
    this.#deps = deps;
  }

  /** Fills each printer that comes back, and each reachable one when the tracker starts. */
  start(tracker: Pick<RunTracker, 'onComeBack' | 'refreshPrintTimes'>): void {
    this.#tracker = tracker;
    tracker.onComeBack((printerId) => this.fill(printerId));
  }

  /**
   * Fills the printer's runs now. A failure is reported and leaves the printer to the next time it
   * comes back; it never rejects, so it never holds up the runs the tracker follows.
   */
  async fill(printerId: string): Promise<void> {
    try {
      await this.#fill(printerId);
    } catch (error) {
      this.#deps.onHookError(error, TAP);
    }
  }

  async #fill(printerId: string): Promise<void> {
    const { farm, runs, system } = this.#deps;
    if (await system.printTimesBackfilled(printerId)) return;
    const view = farm.view(printerId);
    const adapter = farm.adapter(printerId);
    if (view === null || adapter === null || !isReady(view)) return;
    const missing = await runs.missingPrintTimes(printerId);
    const oldest = missing[0];
    if (oldest !== undefined && adapter.jobsSince !== undefined) {
      const jobs = await adapter.jobsSince(new Date(oldest.createdAt.getTime() - LOOKBACK_MS));
      const byId = new Map((jobs ?? []).map((job) => [job.jobId, job]));
      let filled = 0;
      for (const run of missing) {
        const job = byId.get(run.jobId);
        if (job?.status !== 'completed' || job.printDurationS === null) continue;
        await runs.setPrintedS(run.id, job.printDurationS);
        filled += 1;
      }
      // The versions' times from history moved, and prints under way may print one of them.
      if (filled > 0) this.#tracker?.refreshPrintTimes();
    }
    await system.markPrintTimesBackfilled(printerId);
  }
}
