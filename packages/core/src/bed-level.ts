/** The two kinds of bed measurement, each judged against its own limit. */
export type BedMeasurementKind = 'quick' | 'controlled';

/** How a bed measurement ended. */
export type BedMeasurementOutcome = 'done' | 'failed' | 'interrupted';

/** What started a controlled measurement; quick meshes have none (null). */
export type BedMeasurementTrigger = 'manual' | 'automatic' | 'forced';

/** The profile name the farm uses for its bed measurements on every printer. */
export const BED_PROFILE = 'plastic_barrel';

/** The bed mesh a printer reports after a measurement, as Moonraker's bed_mesh object shows it. */
export interface BedMeshReading {
  /** The probed heights, one row per Y line of the mesh, in millimetres. */
  matrix: number[][];
  /** The lowest-X, lowest-Y corner `[x, y]` of the area the mesh covers, in bed millimetres; null when unknown. */
  min: [number, number] | null;
  /** The highest-X, highest-Y corner `[x, y]` of the area the mesh covers, in bed millimetres; null when unknown. */
  max: [number, number] | null;
  /** The profile that is active on the printer, or null when none is. */
  profileName: string | null;
  /**
   * The profiles saved on the printer, each as its probed matrix. In a `bed_mesh` event these are the
   * profiles the printer had saved before this mesh changed: Klipper saves a freshly probed mesh into
   * a profile at once, so the profiles read afterwards would always contain it. In what
   * `PrinterAdapter.bedMesh()` answers they are the profiles saved now.
   */
  savedProfiles: Record<string, number[][]>;
}

/** One bed measurement as the farm stores it. */
export interface BedMeasurement {
  id: string;
  printerId: string;
  kind: BedMeasurementKind;
  outcome: BedMeasurementOutcome;
  /** What started a controlled measurement; null for quick meshes. */
  trigger: BedMeasurementTrigger | null;
  startedAt: Date;
  /** How long the measurement took, in seconds; null when it did not finish. */
  durationS: number | null;
  bedTemperatureC: number | null;
  nozzleTemperatureC: number | null;
  /** The probed heights, or null when no mesh was read. */
  matrix: number[][] | null;
  /** The lowest-X, lowest-Y corner `[x, y]` of the area the mesh covers, in bed millimetres; null when unknown. */
  min: [number, number] | null;
  /** The highest-X, highest-Y corner `[x, y]` of the area the mesh covers, in bed millimetres; null when unknown. */
  max: [number, number] | null;
  /** The highest point minus the lowest, in millimetres; null when there are no points. */
  deviationMm: number | null;
  /** The limit the deviation was judged against, in millimetres; null when not judged. */
  limitMm: number | null;
  /** The reason the measurement failed or was interrupted; null otherwise. */
  error: string | null;
}

/** Rounds to a micrometre, the finest step a bed mesh is read in. */
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The spread of a bed mesh: the highest point minus the lowest, in millimetres. Null for no points. */
export function deviationMm(matrix: number[][]): number | null {
  const values = matrix.flat();
  if (values.length === 0) return null;
  return round(Math.max(...values) - Math.min(...values));
}

/** The limits the farm allows for a bed, in millimetres. */
export interface BedLimits {
  controlledMm: number;
  quickMm: number;
}

/** Turns the saved bed settings into limits. A quick limit of 0 means unset and is twice the controlled limit. */
export function resolveBedLimits(values: {
  bedLimitMm: number;
  bedQuickLimitMm: number;
}): BedLimits {
  return {
    controlledMm: values.bedLimitMm,
    quickMm: values.bedQuickLimitMm > 0 ? values.bedQuickLimitMm : values.bedLimitMm * 2,
  };
}

/** The limit that applies to a measurement of this kind. */
export function limitFor(kind: BedMeasurementKind, limits: BedLimits): number {
  return kind === 'quick' ? limits.quickMm : limits.controlledMm;
}

/** True when a deviation is strictly above its limit; a deviation exactly at the limit passes. */
export function exceedsLimit(deviationMm: number, limitMm: number): boolean {
  return deviationMm > limitMm;
}

/** True when both matrices have the same shape and every value is identical. */
export function matricesEqual(a: number[][], b: number[][]): boolean {
  if (a.length !== b.length) return false;
  return a.every((row, rowIndex) => {
    const other = b[rowIndex];
    return (
      other !== undefined &&
      row.length === other.length &&
      row.every((value, columnIndex) => value === other[columnIndex])
    );
  });
}
