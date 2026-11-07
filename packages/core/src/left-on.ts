import { decidesSight, type PrinterSnapshot } from './printer.ts';

/**
 * Whether the snapshot shows a printer left on (spec 4.13.6); null when it cannot tell. A paused job
 * is never left on: a printer paused for a runout holds its motors so the head keeps its place.
 */
export function isLeftOn(snapshot: PrinterSnapshot): boolean | null {
  if (!decidesSight(snapshot)) return null;
  if (snapshot.job.state === 'printing' || snapshot.job.state === 'paused') return false;
  return snapshot.heaters.some((heater) => heater.target > 0) || snapshot.steppersEnabled === true;
}

export interface LeftOnStep {
  /** Since when the printer has been left on, as it should be kept; null when it is not. */
  since: Date | null;
  /** What to do with the `left_on` warning. */
  action: 'open' | 'close' | null;
}

/**
 * One step of the left-on check. `leftOn` is `isLeftOn` of the latest snapshot, `open` whether the
 * warning is open now, `thresholdMin` the printer's `leftOnWarnMin` (0 turns the check off).
 */
export function stepLeftOn(input: {
  since: Date | null;
  open: boolean;
  leftOn: boolean | null;
  now: Date;
  thresholdMin: number;
}): LeftOnStep {
  const { open, leftOn, now, thresholdMin } = input;
  if (thresholdMin === 0 || leftOn === false) {
    return { since: null, action: open ? 'close' : null };
  }
  if (leftOn === null) return { since: input.since, action: null };
  const since = input.since ?? now;
  const due = now.getTime() - since.getTime() >= thresholdMin * 60_000;
  return { since, action: !open && due ? 'open' : null };
}
