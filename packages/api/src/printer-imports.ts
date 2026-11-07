import { randomUUID } from 'node:crypto';
import { type Clock, callSafely, type FarmHooks } from '@plastic-barrel/core';

/** How long a finished import stays listed, so that its page can read how it ended. */
const KEPT_MS = 10 * 60_000;

/** What became of one file: its upload as the route answers it, or why it did not arrive. */
export type ImportOutcome = { result: unknown } | { error: string };

export interface ImportJob {
  id: string;
  printerId: string;
  printerName: string;
  path: string;
  name: string;
  by: string | null;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  sentBytes: number;
  /** Zero while the size is not known. */
  totalBytes: number;
  startedAt: Date;
  endedAt: Date | null;
  result: unknown;
  error: string | null;
}

export interface PrinterImportDeps {
  hooks: FarmHooks;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
  /** Takes one file off the printer. `onBytes` hears how far it got and, once known, its size. */
  run: (
    job: ImportJob,
    signal: AbortSignal,
    onBytes: (sentBytes: number, totalBytes?: number) => void,
  ) => Promise<ImportOutcome>;
}

/**
 * Files on their way from a printer into the manager (M2b spec 3.2). The request that starts them
 * ends long before a large file does, or a reverse proxy would cut it. They are not stored: an
 * import a restart cuts off is gone, and a person starts it again.
 */
export class PrinterImports {
  readonly #deps: PrinterImportDeps;
  readonly #jobs = new Map<string, ImportJob>();
  readonly #controllers = new Map<string, AbortController>();
  /** The jobs past their turn in line. */
  readonly #begun = new Set<string>();
  /** One file at a time per printer: each goes through the store, and its link is narrow. */
  readonly #lines = new Map<string, Promise<unknown>>();

  constructor(deps: PrinterImportDeps) {
    this.#deps = deps;
  }

  /** Starts the files in order. The promises settle when each file has arrived or failed. */
  start(
    printer: { id: string; name: string },
    paths: string[],
    by: string | null,
  ): Array<{ job: ImportJob; ended: Promise<ImportOutcome> }> {
    this.#forget();
    return paths.map((path) => {
      const job: ImportJob = {
        id: randomUUID(),
        printerId: printer.id,
        printerName: printer.name,
        path,
        name: path.slice(path.lastIndexOf('/') + 1),
        by,
        state: 'running',
        sentBytes: 0,
        totalBytes: 0,
        startedAt: this.#deps.clock.now(),
        endedAt: null,
        result: null,
        error: null,
      };
      const controller = new AbortController();
      this.#jobs.set(job.id, job);
      this.#controllers.set(job.id, controller);
      const turn = this.#lines.get(printer.id) ?? Promise.resolve();
      const ended = turn.then(() => this.#run(job, controller.signal));
      this.#lines.set(
        printer.id,
        ended.catch(() => undefined),
      );
      return { job, ended };
    });
  }

  list(): ImportJob[] {
    this.#forget();
    return [...this.#jobs.values()];
  }

  /** Stops a running import; false for one that is gone or over. */
  cancel(id: string): boolean {
    const job = this.#jobs.get(id);
    if (job?.state !== 'running') return false;
    this.#controllers.get(id)?.abort();
    // Still in line: nothing has to stop, so it need not wait for the file in front of it.
    if (!this.#begun.has(id)) this.#end(job, { error: 'cancelled' }, true);
    return true;
  }

  stop(): void {
    for (const controller of this.#controllers.values()) controller.abort();
  }

  async #run(job: ImportJob, signal: AbortSignal): Promise<ImportOutcome> {
    if (signal.aborted) return { error: 'cancelled' };
    this.#begun.add(job.id);
    const outcome = await this.#deps
      .run(job, signal, (sentBytes, totalBytes) => {
        job.sentBytes = sentBytes;
        if (totalBytes !== undefined) job.totalBytes = totalBytes;
        this.#changed(job.id);
      })
      .catch((error: unknown) => {
        this.#deps.onHookError(error, 'import');
        return { error: 'unavailable' };
      });
    this.#end(job, outcome, signal.aborted);
    return outcome;
  }

  #end(job: ImportJob, outcome: ImportOutcome, cancelled: boolean): void {
    if ('result' in outcome) {
      job.result = outcome.result;
      job.state = 'done';
    } else if (cancelled) {
      job.state = 'cancelled';
    } else {
      job.error = outcome.error;
      job.state = 'failed';
    }
    job.endedAt = this.#deps.clock.now();
    this.#controllers.delete(job.id);
    this.#begun.delete(job.id);
    this.#changed(job.id);
  }

  #changed(importId: string): void {
    void callSafely(this.#deps.hooks.importChanged, { importId }, this.#deps.onHookError);
  }

  #forget(): void {
    const before = this.#deps.clock.now().getTime() - KEPT_MS;
    for (const [id, job] of this.#jobs) {
      if (job.endedAt !== null && job.endedAt.getTime() < before) this.#jobs.delete(id);
    }
  }
}
