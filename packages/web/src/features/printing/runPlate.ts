import type { PrintRun } from './queries.ts';
import type { OneOffTarget, PlateTarget } from './StartDialog.tsx';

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

/** The name of the file a run printed, without its folders: "Keychain cat.gcode". */
export function runFileName(run: PrintRun): string {
  return run.path?.slice(run.path.lastIndexOf('/') + 1) ?? '';
}

/**
 * What a run with no plate is called: a one-off file by its name without `.gcode` or `.bgcode`
 * ("Keychain cat", plain printing 5.6), any other file by its whole name.
 */
export function runFileTitle(run: PrintRun): string {
  const name = runFileName(run);
  return run.uploadId === null ? name : name.replace(/\.b?gcode$/i, '');
}

/** The picture of a run: its plate version's, or its one-off file's; null for any other file. */
export function runThumbnail(run: PrintRun): string | null {
  if (run.versionId !== null && run.plate !== null) return versionThumbnail(run.versionId);
  return run.uploadId === null ? null : `/api/uploads/${run.uploadId}/thumbnail`;
}

/**
 * The one-off file a run printed, to start again while the farm keeps it (plain printing 5.4); null
 * for any other run, and once the file is deleted or linked to a plate.
 */
export function runOneOff(run: PrintRun): OneOffTarget | null {
  if (run.uploadId === null || !run.uploadKept || run.plate !== null) return null;
  return { id: run.uploadId, name: runFileName(run), thumbnailUrl: runThumbnail(run) };
}

/**
 * The run a repeat prints again: the newest that reached printing, as the server's repeat picks it
 * (M2c spec 6), so a start that failed before printing does not count. Runs come newest first.
 */
export function lastPrinted(runs: PrintRun[]): PrintRun | undefined {
  return runs.find((run) => run.reachedAt.printing !== undefined);
}
