import { type BedLimits, type BedMeasurementKind, exceedsLimit, limitFor } from './bed-level.ts';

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

/** A finished measurement as the bed warning weighs it: when it started and how far the bed deviated. */
export interface BedResult {
  at: Date;
  deviationMm: number;
}

/**
 * The bed warning the latest controlled and quick results call for under `limits`, or null for none:
 * the measurement it stands on, with the limit that measurement exceeds. This is where `stepBedWarning`
 * ends up after every measurement so far, judged again: a controlled result decides alone, and a quick
 * mesh counts only when it came after it, so a controlled warning never closes on a quick mesh.
 */
export function bedWarningDue(
  latest: { quick: BedResult | null; controlled: BedResult | null },
  limits: BedLimits,
): { kind: BedMeasurementKind; deviationMm: number; limitMm: number } | null {
  const { quick, controlled } = latest;
  if (controlled !== null) {
    const limitMm = limitFor('controlled', limits);
    if (exceedsLimit(controlled.deviationMm, limitMm)) {
      return { kind: 'controlled', deviationMm: controlled.deviationMm, limitMm };
    }
  }
  if (quick === null || (controlled !== null && quick.at <= controlled.at)) return null;
  const limitMm = limitFor('quick', limits);
  return exceedsLimit(quick.deviationMm, limitMm)
    ? { kind: 'quick', deviationMm: quick.deviationMm, limitMm }
    : null;
}

/** The words of a bed warning, such as "0.67 mm over 0.5 mm": two decimals, a limit without trailing zeros. */
export function bedWarningMessage(deviationMm: number, limitMm: number): string {
  return `${deviationMm.toFixed(2)} mm over ${Number(limitMm.toFixed(2))} mm`;
}
