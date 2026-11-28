import type { BedLevelSettings } from './bed-level-settings.ts';
import type { MeasurementNeed, MeasurementSchedule } from './scheduler/model.ts';

const DAY_MS = 86_400_000;
/** Homing before a measurement, in seconds, until the printer's own runs say otherwise. */
const HOMING_S = 90;
/** Probing one point of the mesh, in seconds. */
const PER_POINT_S = 5;
/** The share of a measured run spent heating, for the power slot. */
const HEAT_SHARE = 0.4;

/**
 * Whether a printer's controlled measurement is due (bed level 6.1), forced (6.5) or overdue (6.6).
 * Only finished controlled measurements count, so a failed or interrupted one changes nothing.
 */
export function dueState(input: {
  settings: Pick<BedLevelSettings, 'autoOn' | 'intervalDays' | 'forceDays'>;
  lastControlledDoneAt: Date | null;
  now: Date;
}): { due: boolean; forced: boolean; overdue: boolean } {
  const { settings, lastControlledDoneAt, now } = input;
  const ageDays =
    lastControlledDoneAt === null
      ? Number.POSITIVE_INFINITY
      : (now.getTime() - lastControlledDoneAt.getTime()) / DAY_MS;
  return {
    due: ageDays > settings.intervalDays,
    forced: settings.forceDays !== null && ageDays > settings.forceDays,
    overdue:
      settings.autoOn && lastControlledDoneAt !== null && ageDays > 2 * settings.intervalDays,
  };
}

/** What a printer with automatic measurement on needs at `at`; null when nothing is due. */
export function measurementNeedAt(schedule: MeasurementSchedule, at: Date): MeasurementNeed | null {
  const { lastDoneAt, intervalDays, forceDays, expectedS, heatUpS } = schedule;
  const state = dueState({
    settings: { autoOn: true, intervalDays, forceDays },
    lastControlledDoneAt: lastDoneAt,
    now: at,
  });
  if (!state.due && !state.forced) return null;
  return { due: state.due, forced: state.forced, expectedS, heatUpS };
}

/**
 * How long a controlled measurement takes (bed level 8.3): the median of the printer's recent
 * finished runs from the third on, otherwise homing, heating, soak and probing worked out.
 * `heatUpS` is the part that holds a power slot.
 */
export function expectedDurationS(input: {
  recentDurationsS: number[];
  settings: BedLevelSettings;
  points: number;
  preheatS: number;
}): { durationS: number; heatUpS: number } {
  const recent = input.recentDurationsS.slice(0, 5);
  if (recent.length >= 3) {
    const sorted = [...recent].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 1
        ? (sorted[middle] ?? 0)
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
    return { durationS: median, heatUpS: Math.round(median * HEAT_SHARE) };
  }
  return {
    durationS: HOMING_S + input.preheatS + input.settings.soakMin * 60 + input.points * PER_POINT_S,
    heatUpS: input.preheatS,
  };
}
