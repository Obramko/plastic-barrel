import type { ArchivedSpool } from '@plastic-barrel/core';
import type { SpoolWeightStore, SpoolWeights } from './spool-weights.ts';
import type { ServerSpoolmanDirectory } from './spoolman-directory.ts';

/**
 * Archived spools with the used weight their printers counted: Spoolman's less every change that was
 * not printing. A spool the farm corrected would otherwise read as one Spoolman counted right, and the
 * densities learned from it would lose the correction (corrected grams design).
 */
export function countedArchive(
  spoolman: Pick<ServerSpoolmanDirectory, 'archivedSpools'>,
  store: Pick<SpoolWeightStore, 'all'>,
): () => Promise<ArchivedSpool[] | null> {
  return async () => {
    const spools = await spoolman.archivedSpools();
    if (spools === null) return null;
    const records = await store.all();
    return spools.map((spool) => {
      const record = records.get(spool.id);
      const same =
        record !== undefined &&
        (record.registeredAt?.getTime() ?? null) === (spool.registeredAt?.getTime() ?? null);
      return same ? { ...spool, usedG: spool.usedG - record.notPrintedG } : spool;
    });
  };
}

/**
 * The farm's Spoolman as everything that shows or decides with grams reads it: the spools carry the
 * corrected grams, the archived ones what their printers counted. One spool read by itself stays as
 * Spoolman has it.
 */
export function weighedDirectory(
  spoolman: ServerSpoolmanDirectory,
  weights: Pick<SpoolWeights, 'weighed'>,
  store: Pick<SpoolWeightStore, 'all'>,
): ServerSpoolmanDirectory {
  return {
    ...spoolman,
    async spools() {
      const spools = await spoolman.spools();
      return spools === null ? null : weights.weighed(spools);
    },
    archivedSpools: countedArchive(spoolman, store),
  };
}
