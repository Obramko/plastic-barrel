import {
  buildCatalogInput,
  type RunVersion,
  runVersionsOf,
  type SchedulerOrder,
  type SchedulerPlate,
  type SpoolmanDirectory,
} from '@plastic-barrel/core';
import type { CatalogInputRepository } from '@plastic-barrel/db';

/** The catalog half of the scheduler's input (M2a spec section 7). */
export interface CatalogInput {
  plates: SchedulerPlate[];
  orders: SchedulerOrder[];
  /** Every plate version by id, for what running prints deliver and when they end. */
  versions: Map<string, RunVersion>;
}

/**
 * Builds the scheduler's catalog input from the database and the farm's Spoolman filaments. `SchedulerInputs` reads it for the whole input (M3 plan, Task 7.1).
 */
export class CatalogInputSource {
  readonly #deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments'>;
  };

  constructor(deps: {
    repository: CatalogInputRepository;
    spoolman: Pick<SpoolmanDirectory, 'filaments'>;
  }) {
    this.#deps = deps;
  }

  async build(): Promise<CatalogInput> {
    const filaments = await this.#deps.spoolman.filaments();
    const snapshot = await this.#deps.repository.snapshot();
    const { plates, orders } = buildCatalogInput(snapshot, filaments);
    return { plates, orders, versions: runVersionsOf(snapshot) };
  }
}
