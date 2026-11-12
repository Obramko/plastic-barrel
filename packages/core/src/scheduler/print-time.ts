import type { SchedulerPlate } from './model.ts';

/** How many of the latest finished runs the history-based print time looks at. */
const RUNS = 5;

/**
 * The print time the engine plans with (scheduler spec 17.7): the one from the finished runs of the
 * plate's version when there is one, else the slicer's.
 */
export function printTimeS(plate: Pick<SchedulerPlate, 'durationS' | 'historyS'>): number {
  return plate.historyS ?? plate.durationS;
}

/**
 * The print time from the finished runs of one plate version on its printer profile, oldest first:
 * the median of the last five. Null without a run, so the slicer's time stays.
 */
export function printTimeFromHistory(printedS: number[]): number | null {
  const last = printedS.slice(-RUNS).sort((a, b) => a - b);
  if (last.length === 0) return null;
  const middle = Math.floor(last.length / 2);
  return last.length % 2 === 1
    ? (last[middle] as number)
    : ((last[middle - 1] as number) + (last[middle] as number)) / 2;
}
