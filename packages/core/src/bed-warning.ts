import { type BedMeasurementKind, exceedsLimit } from './bed-level.ts';

/**
 * What a measurement does to the bed warning of a printer (spec 9.1): `open` raises one, `upgrade`
 * turns a warning that a quick mesh opened into a controlled one, `close` ends it, `none` changes
 * nothing.
 */
export type BedWarningAction = 'none' | 'open' | 'upgrade' | 'close';

/**
 * Decides what `measurement` does to the bed warning that is open, if any. `origin` is the kind of
 * measurement the warning stands on. A controlled measurement is the more trustworthy of the two, so
 * a warning it opened closes only with a controlled measurement within its limit, while one a quick
 * mesh opened closes with any good measurement.
 */
export function stepBedWarning(
  open: { origin: BedMeasurementKind } | null,
  measurement: { kind: BedMeasurementKind; deviationMm: number; limitMm: number },
): BedWarningAction {
  const over = exceedsLimit(measurement.deviationMm, measurement.limitMm);
  if (open === null) return over ? 'open' : 'none';
  if (open.origin === 'quick') {
    if (!over) return 'close';
    return measurement.kind === 'controlled' ? 'upgrade' : 'none';
  }
  return !over && measurement.kind === 'controlled' ? 'close' : 'none';
}

/** The words of a bed warning, such as "0.67 mm over 0.5 mm": two decimals, a limit without trailing zeros. */
export function bedWarningMessage(deviationMm: number, limitMm: number): string {
  return `${deviationMm.toFixed(2)} mm over ${Number(limitMm.toFixed(2))} mm`;
}
