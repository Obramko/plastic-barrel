import type { RunoutAdvice, SchedulerPlate, Spool } from './model.ts';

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
 * What to tell people about a spool that will run out (scheduler spec 8.3, 8.4, main spec 4.5.8): 'change_now' when leaving it would idle the printer longer than maxIdleS, or always on an avoid-runouts day; 'leave_it' when the visit that swaps it comes within maxIdleS; 'none' without a runout. swapAt is when that visit is done with the spool, null past the horizon. idleS is the wait from the runout to swapAt, without an end when no visit swaps it.
 */
export function runoutAdvice(args: {
  runoutAt: Date | null;
  swapAt: Date | null;
  now: Date;
  maxIdleS: number;
  avoidRunouts: boolean;
}): RunoutAdvice {
  const { runoutAt: runout, swapAt, maxIdleS, avoidRunouts } = args;
  if (runout === null) return { advice: 'none', idleS: 0, runoutAt: null };
  // With no visit after the runout nobody is known to come: the wait has no end the forecast sees.
  const idleS =
    swapAt === null ? Number.POSITIVE_INFINITY : (swapAt.getTime() - runout.getTime()) / 1000;
  const advice = avoidRunouts || idleS > maxIdleS ? 'change_now' : 'leave_it';
  return { advice, idleS, runoutAt: runout };
}
