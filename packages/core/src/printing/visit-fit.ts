/** Where a print lands among the planned visits. */
export interface VisitFit {
  /** The visit that clears it. */
  visitAt: Date;
  /** How long the finished print waits for that visit. */
  waitS: number;
  /** Whether the wait is within the tolerance. */
  close: boolean;
  /** A visit the print misses by no more than the tolerance; null for none. */
  missedAt: Date | null;
  missedByS: number | null;
}

const seconds = (ms: number) => Math.round(ms / 1000);

/** When a print started at `now` is ready to clear, as the scheduler plays a start forward. */
export function printReadyAt(
  now: Date,
  times: { preheatS: number; startMeshS: number; durationS: number; coolingS: number },
): Date {
  const { preheatS, startMeshS, durationS, coolingS } = times;
  return new Date(now.getTime() + (preheatS + startMeshS + durationS + coolingS) * 1000);
}

/**
 * The first planned visit at or after a print is ready, over all of `visits`, and a visit it just
 * misses (F89, decision 4). Null past the last planned visit.
 */
export function visitFit(readyAt: Date, visits: Date[], toleranceS: number): VisitFit | null {
  const ready = readyAt.getTime();
  const sorted = visits.map((visit) => visit.getTime()).sort((a, b) => a - b);
  const next = sorted.find((visit) => visit >= ready);
  if (next === undefined) return null;
  const before = sorted.findLast((visit) => visit < ready);
  const missedByS = before === undefined ? null : seconds(ready - before);
  const missed = before !== undefined && missedByS !== null && missedByS <= toleranceS;
  const waitS = seconds(next - ready);
  return {
    visitAt: new Date(next),
    waitS,
    close: waitS <= toleranceS,
    missedAt: missed ? new Date(before) : null,
    missedByS: missed ? missedByS : null,
  };
}
