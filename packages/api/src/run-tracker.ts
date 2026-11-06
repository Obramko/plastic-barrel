import {
  type Clock,
  callSafely,
  type FarmHooks,
  type FarmRuntime,
  followJob,
  type PrinterView,
  type PrintRun,
  type RunState,
  runFilaments,
} from '@plastic-barrel/core';
import type { PlateRepository, PrintRunRepository, StockRepository } from '@plastic-barrel/db';
import { announceTouched } from './order-events.ts';

const TAP = 'run-tracker';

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
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** What a printer says that can move its run; the rest of a snapshot changes all the time. */
function runSignals(view: PrinterView): string {
  const { connection, klippy, job } = view.snapshot;
  return JSON.stringify([connection, klippy, job.state, job.filename, view.spool?.id]);
}

/**
 * Follows open runs on their printers and settles ended ones when a plate is cleared (M2b spec 4,
 * plan R13). Work on one printer runs one step at a time, in the order it came.
 */
export class RunTracker {
  readonly #deps: RunTrackerDeps;
  readonly #chains = new Map<string, Promise<void>>();
  readonly #signals = new Map<string, string>();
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
    hooks.plateCleared.tapPromise(TAP, async ({ printerIds, by }) => {
      await Promise.all(printerIds.map((id) => this.#enqueue(id, () => this.#settle(id, by))));
    });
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
    if (view === null || run === null) return;
    const { connection, klippy, job } = view.snapshot;
    // Until Klipper is ready the job in a snapshot is empty or old, and says nothing.
    const step = followJob(run, job, klippy === 'ready' ? connection : 'connecting');
    let current = run;
    if (step !== null) {
      const moved = await runs.setState(run.id, step.state, clock.now(), step);
      if (moved === null) return;
      current = moved;
      await this.#raise(run.id, printerId);
    }
    if (current.state !== 'printing') return;
    await this.#readJobId(current, printerId);
    await this.#recordSpool(current, view);
  }

  /** Moonraker's job id, once, when the printer's newest job is the run's file (R12). */
  async #readJobId(run: PrintRun, printerId: string): Promise<void> {
    if (run.jobId !== null) return;
    const last = await this.#deps.farm.adapter(printerId)?.lastJob?.();
    if (last?.filename === run.path && last !== undefined && last !== null) {
      await this.#deps.runs.setJobId(run.id, last.jobId);
    }
  }

  /** The active spool changing during the print is a change of the slot printing (spec 4.2). */
  async #recordSpool(run: PrintRun, view: PrinterView): Promise<void> {
    const { spool } = view;
    const known = run.spoolChanges.at(-1) ?? run.slots[0];
    if (spool === null || spool.source !== 'spoolman' || known === undefined) return;
    if (known.spoolId === spool.id) return;
    await this.#deps.runs.recordSpoolChange(run.id, {
      slot: 0,
      at: this.#deps.clock.now(),
      spoolId: spool.id,
      filamentId: spool.filamentId,
      manual: null,
    });
    await this.#raise(run.id, view.id);
  }

  /** Lands the parts of the printer's ended runs and settles them (R13). */
  async #settle(printerId: string, by: string | null): Promise<void> {
    const { runs, stock, plates, clock, hooks, onHookError } = this.#deps;
    for (const run of await runs.unsettled(printerId)) {
      if (run.versionId !== null && run.allocation.length > 0) {
        const version = await plates.version(run.versionId);
        const touched = await stock.recordGoodParts(
          {
            runId: run.id,
            lines: run.allocation,
            filaments: runFilaments(run, version?.roles ?? []),
          },
          { userId: by },
        );
        await announceTouched(hooks, touched, onHookError);
      }
      await runs.markSettled(run.id, clock.now());
      await this.#raise(run.id, printerId);
    }
  }
}
