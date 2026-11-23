import {
  buildCatalogInput,
  type FarmRuntime,
  type RunningWork,
  type RunVersion,
  runVersionsOf,
  type SchedulerOrder,
  type SchedulerPlate,
  type SpareSpool,
  type SpoolmanDirectory,
  spareSpoolsOf,
} from '@plastic-barrel/core';
import type { CatalogInputRepository } from '@plastic-barrel/db';

/** The catalog half of the scheduler's input (M2a spec section 7). */
export interface CatalogInput {
  plates: SchedulerPlate[];
  orders: SchedulerOrder[];
  spareSpools: SpareSpool[];
  /** Every plate version by id, for what running prints deliver and when they end. */
  versions: Map<string, RunVersion>;
}

/**
 * Builds the scheduler's catalog input from the database, the farm's Spoolman and the printers'
 * active spools; running work comes from the print runs (`RunningWork`). `SchedulerInputs` reads
 * it for the whole input (M3 plan, Task 7.1).
 */
export class CatalogInputSource {
  readonly #deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments' | 'spools'>;
    farm: Pick<FarmRuntime, 'views'>;
    running: RunningWork;
  };

  constructor(deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments' | 'spools'>;
    farm: Pick<FarmRuntime, 'views'>;
    running: RunningWork;
  }) {
    this.#deps = deps;
  }

  async build(): Promise<CatalogInput> {
    const filaments = await this.#deps.spoolman.filaments();
    const snapshot = await this.#deps.repository.snapshot(filaments);
    const open = snapshot.book.batches.filter((b) => b.state === 'open').map((b) => b.id);
    const running = await this.#deps.running.forBatches(open);
    const { plates, orders } = buildCatalogInput(snapshot, filaments, running);
    const active = new Set(
      this.#deps.farm
        .views()
        .flatMap((view) =>
          view.spool?.source === 'spoolman' && view.spool.id !== null ? [view.spool.id] : [],
        ),
    );
    const spareSpools = spareSpoolsOf(await this.#deps.spoolman.spools(), active, filaments);
    return { plates, orders, spareSpools, versions: runVersionsOf(snapshot) };
  }
}
