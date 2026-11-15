import { type PrinterDensity, printerDensities } from '@plastic-barrel/core';
import type { DensityCorrectionLog } from './routes/filament-density.ts';
import type { ServerSpoolmanDirectory } from './spoolman-directory.ts';

export interface PrinterDensitiesDeps {
  spoolman: Pick<ServerSpoolmanDirectory, 'filaments' | 'archivedSpools'>;
  corrections: Pick<DensityCorrectionLog, 'list'>;
  /** The printers each Spoolman spool stood on, from the spool history. */
  history: { printersBySpool(): Promise<Map<string, string[]>> };
}

/**
 * The density each Spoolman filament has on each printer (density per printer, F162 step 2), worked
 * out afresh from the farm's Spoolman, the densities the farm wrote and the spool history.
 */
export class PrinterDensities {
  readonly #deps: PrinterDensitiesDeps;

  constructor(deps: PrinterDensitiesDeps) {
    this.#deps = deps;
  }

  /** Each filament's densities on printers, by filament id; a filament without any is left out. */
  async byFilament(): Promise<Map<string, PrinterDensity[]>> {
    const [filaments, archived, corrections, stood] = await Promise.all([
      this.#deps.spoolman.filaments(),
      this.#deps.spoolman.archivedSpools(),
      this.#deps.corrections.list(),
      this.#deps.history.printersBySpool(),
    ]);
    const out = new Map<string, PrinterDensity[]>();
    for (const filament of filaments ?? []) {
      const own = (archived ?? []).filter((spool) => spool.filamentId === filament.id);
      const densities = printerDensities(
        filament.density ?? null,
        own,
        corrections,
        (spoolId) => stood.get(spoolId) ?? [],
      );
      if (densities.length > 0) out.set(filament.id, densities);
    }
    return out;
  }

  /**
   * The density a spool's filament has on a printer, when the spool stood on that printer only or on
   * none yet; null when it stood elsewhere too or the filament has no density on the printer.
   */
  async forSpool(
    printerId: string,
    spool: { id: string; filamentId: string },
  ): Promise<number | null> {
    const stood = await this.#deps.history.printersBySpool();
    if ((stood.get(spool.id) ?? []).some((other) => other !== printerId)) return null;
    const densities = await this.byFilament();
    const own = densities.get(spool.filamentId)?.find((entry) => entry.printerId === printerId);
    return own?.density ?? null;
  }
}
