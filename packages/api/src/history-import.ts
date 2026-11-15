import type { Clock, FarmHooks, FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { PrinterHistoryRepository } from '@plastic-barrel/db';

const TAP = 'history-import';

/** How long after a failed read the printer's history is asked for again. */
export const RETRY_MS = 5 * 60_000;

/** The start of every printer's history: `server.history.list` counts from after it. */
const ALL_OF_IT = new Date(0);

export interface HistoryImportDeps {
  farm: Pick<FarmRuntime, 'views' | 'adapter'>;
  hooks: Pick<FarmHooks, 'printerUpdated' | 'printerRemoved'>;
  printerHistory: PrinterHistoryRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
  /** Called once a printer's history is read and kept. */
  read?: (printerId: string) => Promise<void>;
}

/** Where one printer stands: read, being read, or failed at a time and waiting to retry. */
type State = { read: true } | { reading: Promise<void> } | { failedAt: Date };

/**
 * Reads each printer's own job history into the farm once, so its mileage reaches back before the
 * farm followed it: every printer when the server first runs with this, and every printer added
 * since. It reads in the background as soon as the printer's Moonraker is reachable, so it never
 * holds up the server's start or the runs the farm follows. A printer that is away is read when it
 * comes back; a read that fails is tried again `RETRY_MS` later, on the printer's next update. It
 * only reads the printer.
 */
export class HistoryImport {
  readonly #deps: HistoryImportDeps;
  readonly #state = new Map<string, State>();
  #stopped = false;

  constructor(deps: HistoryImportDeps) {
    this.#deps = deps;
  }

  /** Follows the printers' updates, and reads each printer reachable now. */
  start(): void {
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => this.#consider(view));
    this.#deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#state.delete(id);
    });
    for (const view of this.#deps.farm.views()) this.#consider(view);
  }

  /** Stops reading new printers and waits for the reads under way. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await this.whenIdle();
  }

  /** Resolves when no history is being read. */
  async whenIdle(): Promise<void> {
    for (;;) {
      const reading = [...this.#state.values()].flatMap((state) =>
        'reading' in state ? [state.reading] : [],
      );
      if (reading.length === 0) return;
      await Promise.allSettled(reading);
    }
  }

  /** As if the printer had just sent an update: reads it when it is due, and waits for that. */
  async seen(printerId: string): Promise<void> {
    const view = this.#deps.farm.views().find((one) => one.id === printerId);
    if (view !== undefined) this.#consider(view);
    await this.whenIdle();
  }

  #consider(view: PrinterView): void {
    if (this.#stopped || view.snapshot.connection !== 'online') return;
    const state = this.#state.get(view.id);
    if (state !== undefined) {
      if (!('failedAt' in state)) return;
      if (this.#deps.clock.now().getTime() - state.failedAt.getTime() < RETRY_MS) return;
    }
    const reading = this.#read(view.id);
    this.#state.set(view.id, { reading });
  }

  async #read(printerId: string): Promise<void> {
    const { farm, printerHistory, clock, onHookError } = this.#deps;
    try {
      if (await printerHistory.isDue(printerId)) {
        const adapter = farm.adapter(printerId);
        // A printer without a history to read has nothing to wait for.
        const jobs = (await adapter?.jobsSince?.(ALL_OF_IT)) ?? [];
        await printerHistory.save(printerId, jobs, clock.now());
        await this.#deps.read?.(printerId);
      }
      this.#state.set(printerId, { read: true });
    } catch (error) {
      this.#state.set(printerId, { failedAt: clock.now() });
      onHookError(error, TAP);
    }
  }
}
