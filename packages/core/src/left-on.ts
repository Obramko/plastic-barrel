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

/**
 * The temperature of the hottest nozzle that still has a target while the job is paused, rounded to
 * a whole degree (notifications design 7.4); null when the job is not paused or no nozzle has a
 * target; undefined when the snapshot cannot tell.
 */
export function pausedNozzleC(snapshot: PrinterSnapshot): number | null | undefined {
  if (!decidesSight(snapshot)) return undefined;
  if (snapshot.job.state !== 'paused') return null;
  const hot = snapshot.heaters.filter((heater) => heater.kind === 'extruder' && heater.target > 0);
  if (hot.length === 0) return null;
  return Math.round(Math.max(...hot.map((heater) => heater.temperature)));
}

/**
 * One step of the warning of a long pause with a hot nozzle (notifications design 7.4): it opens
 * when the job has been paused for `thresholdMin` (the printer's `leftOnWarnMin`), a nozzle still
 * has a target and nobody is on site, and closes when any of those stops holding. `mode` is the
 * printer's `pausedHotNozzle`. The farm never changes a temperature for it.
 */
export function stepPausedHeat(input: {
  open: boolean;
  /** When the current pause began; null when the job is not paused. */
  pausedSince: Date | null;
  /** `pausedNozzleC` of the latest snapshot. */
  nozzleC: number | null | undefined;
  nobodyOnSite: boolean;
  now: Date;
  thresholdMin: number;
  mode: 'warn' | 'off';
}): 'open' | 'close' | null {
  const { open, pausedSince, nozzleC, nobodyOnSite, now, thresholdMin, mode } = input;
  if (nozzleC === undefined) return null;
  const holds =
    mode === 'warn' &&
    thresholdMin > 0 &&
    pausedSince !== null &&
    nozzleC !== null &&
    nobodyOnSite &&
    now.getTime() - pausedSince.getTime() >= thresholdMin * 60_000;
  if (holds) return open ? null : 'open';
  return open ? 'close' : null;
}
