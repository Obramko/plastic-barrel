import type { FarmRuntime } from '@plastic-barrel/core';

const TAP = 'spool-history-fill';

/** A spool as the farm's Spoolman lists it, enough to name its filament. */
interface SpoolFilament {
  id: string;
  filamentId: string;
}

export interface SpoolHistoryFillDeps {
  farm: Pick<FarmRuntime, 'views'>;
  spoolHistory: {
    fillFromHistory(
      printerId: string,
      filamentOf: (spoolId: string) => string | null,
    ): Promise<number>;
  };
  /** The farm's Spoolman; a list is null while it cannot be read. */
  spoolman: {
    spools(): Promise<SpoolFilament[] | null>;
    archivedSpools(): Promise<SpoolFilament[] | null>;
  };
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Builds each printer's spool history from before the farm recorded it, out of the printer's own job
 * history (F161): for every printer when the server starts, and for one whose job history was just
 * read. A printer whose Spoolman is not the farm's gets nothing, as for the live record; a spool the
 * farm's Spoolman does not know, archived ones included, gets no filament.
 */
export class SpoolHistoryFill {
  readonly #deps: SpoolHistoryFillDeps;

  constructor(deps: SpoolHistoryFillDeps) {
    this.#deps = deps;
  }

  /** Builds the past of every printer whose job history is read and has none yet. */
  async fillAll(): Promise<void> {
    for (const view of this.#deps.farm.views()) await this.fill(view.id);
  }

  /** Builds the past of one printer, once its job history is read. Failures are reported. */
  async fill(printerId: string): Promise<void> {
    const { farm, spoolHistory, spoolman, onHookError } = this.#deps;
    try {
      const view = farm.views().find((one) => one.id === printerId);
      if (view === undefined) return;
      if (view.warnings.some((warning) => warning.condition === 'spoolman_mismatch')) return;
      const [stock, archived] = await Promise.all([
        spoolman.spools().catch(() => null),
        spoolman.archivedSpools().catch(() => null),
      ]);
      const filaments = new Map(
        [...(stock ?? []), ...(archived ?? [])].map((spool) => [spool.id, spool.filamentId]),
      );
      await spoolHistory.fillFromHistory(printerId, (id) => filaments.get(id) ?? null);
    } catch (error) {
      onHookError(error, TAP);
    }
  }
}
