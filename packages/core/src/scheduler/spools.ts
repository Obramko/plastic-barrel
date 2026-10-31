import type { Round, RunoutAdvice, SchedulerPlate, Spool } from './model.ts';

/** When the spool runs out during a print that starts at printAt, at the share of the plate's filament the spool still holds; null when it is enough or unknown (remaining null counts as enough). */
export function runoutAt(
  printAt: Date,
  plate: Pick<SchedulerPlate, 'durationS' | 'filamentG'>,
  spoolG: number | null,
): Date | null {
  if (spoolG === null || spoolG >= plate.filamentG) return null;
  const afterS = Math.floor((plate.durationS * Math.max(0, spoolG)) / plate.filamentG);
  return new Date(printAt.getTime() + afterS * 1000);
}

/** Grams left after the plate; null when unknown. When the spool runs out mid-print it is swapped for a full one: the spool's initialG when known, else fullSpoolG (H18), minus what the rest of the plate needs. */
export function spoolAfter(
  spool: Pick<Spool, 'remainingG' | 'initialG'>,
  plate: Pick<SchedulerPlate, 'filamentG'>,
  fullSpoolG: number,
): number | null {
  if (spool.remainingG === null) return null;
  if (spool.remainingG >= plate.filamentG) return spool.remainingG - plate.filamentG;
  return (spool.initialG ?? fullSpoolG) - (plate.filamentG - spool.remainingG);
}

/**
 * What to tell people about a spool that will run out (scheduler spec 8.3, main spec 4.5.8): 'change_now' when leaving it would idle the printer longer than maxIdleS (the runout falls when nobody is there and the next round that could swap it is later than runoutAt + maxIdleS), or always on an avoid-runouts day; 'leave_it' when the next round after the runout comes within maxIdleS; 'none' without a runout. idleS is the wait from the runout to the first round at or after it (0 when someone is there), or the time to the horizon when no round follows.
 */
export function runoutAdvice(args: {
  runoutAt: Date | null;
  rounds: Round[];
  now: Date;
  maxIdleS: number;
  avoidRunouts: boolean;
}): RunoutAdvice {
  const { runoutAt: runout, rounds, maxIdleS, avoidRunouts } = args;
  if (runout === null) return { advice: 'none', idleS: 0, runoutAt: null };
  const at = runout.getTime();
  // A round waits for the print until its latest time, so it is there while it lasts.
  const present = rounds.some((r) => r.at.getTime() <= at && at <= r.latestAt.getTime());
  const next = rounds
    .map((r) => r.at.getTime())
    .filter((t) => t > at)
    .reduce<number | null>((first, t) => (first === null || t < first ? t : first), null);
  // With no round after the runout nobody is known to come: the wait has no end the forecast sees.
  const idleS = present ? 0 : next === null ? Number.POSITIVE_INFINITY : (next - at) / 1000;
  const advice = avoidRunouts || idleS > maxIdleS ? 'change_now' : 'leave_it';
  return { advice, idleS, runoutAt: runout };
}
