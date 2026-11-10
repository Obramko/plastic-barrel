import type { PrintRun } from './queries.ts';
import type { PlateTarget } from './StartDialog.tsx';

/** The picture of a plate version; the server answers 404 for a version without one. */
export function versionThumbnail(versionId: string): string {
  return `/api/plate-versions/${versionId}/files/thumbnail`;
}

/** The plate version a run printed, to start again; null for a run with no plate. */
export function runPlate(run: PrintRun): PlateTarget | null {
  if (run.versionId === null || run.plate === null) return null;
  return {
    plateId: run.plate.id,
    plateName: run.plate.name,
    versionId: run.versionId,
    versionNumber: run.plate.versionNumber,
    thumbnailUrl: versionThumbnail(run.versionId),
  };
}

/**
 * The run a repeat prints again: the newest that reached printing, as the server's repeat picks it
 * (M2c spec 6), so a start that failed before printing does not count. Runs come newest first.
 */
export function lastPrinted(runs: PrintRun[]): PrintRun | undefined {
  return runs.find((run) => run.reachedAt.printing !== undefined);
}
