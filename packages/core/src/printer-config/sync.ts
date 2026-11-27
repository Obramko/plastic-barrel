import type { FarmHooks, PrinterView } from '../hooks.ts';
import { farmConfigFile, type LiveVariable } from './file.ts';
import { type FarmConfigFacts, type FarmConfigState, farmConfigPlan } from './state.ts';

const TAP = 'farm-config';

/** What the sync needs of a Klipper printer; a printer without it is left alone. */
export interface FarmConfigPrinter {
  farmConfigFacts(): Promise<FarmConfigFacts>;
  writeFarmConfig(text: string): Promise<void>;
  setFarmVariable(variable: LiveVariable): Promise<void>;
}

/** Where a printer's file stands, for its page (F213 design 3.4). */
export interface FarmConfigView {
  state: FarmConfigState;
  /** The switch sensors a runout length does not apply to (design 4.3). */
  leftAlone: string[];
  /** Whether the printer's settings need the file: a runout length above 0. */
  needed: boolean;
}

export interface FarmConfigSyncDeps {
  hooks: FarmHooks;
  /** The printer's adapter when it can carry the file; null otherwise. */
  printer(printerId: string): FarmConfigPrinter | null;
  runoutExtraMm(printerId: string): number;
  /** Whether the farm may write to the printer (`PB_PRINT_WRITE_HOSTS`). */
  writesAllowed(printerId: string): Promise<boolean>;
  /** Keeps where the file stands for the printer's view; null when the farm does not manage it. */
  note(printerId: string, view: FarmConfigView | null): Promise<void>;
  onError?: (error: unknown, printerId: string) => void;
}

/**
 * Keeps `plastic-barrel.cfg` on each Klipper printer the farm may write to (F213 design 3.3): when
 * Klipper becomes ready and when a setting the file holds changes, it writes the file if it
 * differs, sets the live values and notes where the file stands. A printer gets the file only once
 * it has something for it, a runout length above 0; a file already there is rewritten, never
 * deleted, as Klipper stops on a missing included file. It never restarts a printer.
 */
export class FarmConfigSync {
  readonly #deps: FarmConfigSyncDeps;
  /** Printers seen with Klipper ready since they last were not. */
  readonly #ready = new Set<string>();
  /** The runout length each printer was last synced with. */
  readonly #lengths = new Map<string, number>();
  readonly #running = new Map<string, Promise<void>>();

  constructor(deps: FarmConfigSyncDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => this.#seen(view));
    this.#deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#ready.delete(id);
      this.#lengths.delete(id);
    });
  }

  /** Syncs a printer again, as after a change of its settings; a printer not ready is skipped. */
  async resync(printerId: string): Promise<void> {
    if (!this.#ready.has(printerId)) return;
    await this.#run(printerId);
  }

  /** Syncs every ready printer again, as after a change of a model's or a profile's settings. */
  async resyncAll(): Promise<void> {
    await Promise.all([...this.#ready].map((id) => this.#run(id)));
  }

  /** Resolves once no sync runs. */
  async whenIdle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running.values());
  }

  #seen(view: PrinterView): void {
    const ready = view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
    if (!ready) {
      this.#ready.delete(view.id);
      return;
    }
    const changed = this.#lengths.get(view.id) !== this.#deps.runoutExtraMm(view.id);
    if (this.#ready.has(view.id) && !changed) return;
    this.#ready.add(view.id);
    void this.#run(view.id);
  }

  /** One sync at a time per printer; a request during a run waits for it and runs after. */
  async #run(printerId: string): Promise<void> {
    const before = this.#running.get(printerId) ?? Promise.resolve();
    const task = before.then(() => this.#sync(printerId));
    this.#running.set(printerId, task);
    try {
      await task;
    } finally {
      if (this.#running.get(printerId) === task) this.#running.delete(printerId);
    }
  }

  async #sync(printerId: string): Promise<void> {
    const deps = this.#deps;
    // Before anything that publishes the view, which comes back here as an update.
    this.#lengths.set(printerId, deps.runoutExtraMm(printerId));
    try {
      const printer = deps.printer(printerId);
      if (printer === null || !(await deps.writesAllowed(printerId))) {
        await deps.note(printerId, null);
        return;
      }
      const runoutExtraMm = deps.runoutExtraMm(printerId);
      const facts = await printer.farmConfigFacts();
      // Nothing for the file to hold, and no file of the farm's there yet: put none there.
      if (runoutExtraMm === 0 && facts.fileText === null) {
        await deps.note(printerId, null);
        return;
      }
      const file = farmConfigFile({ switchSensors: facts.switchSensors, runoutExtraMm });
      const plan = farmConfigPlan(facts, file);
      const view = { state: plan.state, leftAlone: file.leftAlone, needed: runoutExtraMm > 0 };
      try {
        if (plan.write) await printer.writeFarmConfig(file.text);
        for (const variable of plan.set) await printer.setFarmVariable(variable);
      } finally {
        await deps.note(printerId, view);
      }
    } catch (error) {
      deps.onError?.(error, printerId);
    }
  }
}
