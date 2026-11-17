import type { WarningCondition } from './health.ts';
import type { NotificationKind } from './hooks.ts';
import type { WeeklyStretch } from './scheduler/model.ts';
import {
  addDays,
  expandWeekly,
  type Interval,
  localDate,
  localToInstant,
} from './scheduler/time.ts';

/** One quiet window of a weekday, in the person's local time (spec 4.8.3a). */
export interface QuietWindow {
  /** ISO weekday the window starts on: 1 is Monday, 7 is Sunday. */
  day: WeeklyStretch['day'];
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM"; at or before `from` it ends the next day. */
  to: string;
}

/** A person's quiet hours: a week of windows, a one-off stretch and the danger switch. */
export interface QuietHours {
  /** At most one window per weekday. */
  weekly: QuietWindow[];
  /** The end of a "do not disturb" stretch set by hand; null or past when there is none. */
  until: Date | null;
  /** Whether danger to the hardware still rings during quiet hours. */
  dangerRings: boolean;
}

/** Warnings about danger to the hardware: they ring through quiet hours when the switch is on. */
export const QUIET_DANGER_CONDITIONS: readonly WarningCondition[] = [
  'left_on',
  'paused_hot_nozzle',
  'host_overheating',
  'mcu_overheating',
  'driver_overheating',
  'driver_overheated',
  'driver_short_circuit',
  'host_under_voltage',
  'host_under_voltage_since_boot',
];

/** Where "until morning" ends when no quiet window is ahead. */
const MORNING = '08:00';
const DAY_MS = 86_400_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether a week has real "HH:MM" times, weekdays 1 to 7 and at most one window per weekday. */
export function weekIsValid(weekly: readonly QuietWindow[]): boolean {
  const days = new Set<number>();
  for (const window of weekly) {
    if (!Number.isInteger(window.day) || window.day < 1 || window.day > 7) return false;
    if (!HHMM.test(window.from) || !HHMM.test(window.to) || days.has(window.day)) return false;
    days.add(window.day);
  }
  return true;
}

/**
 * The quiet stretches that reach into `from`..`to`, sorted and merged: the weekly windows read in
 * `zone`, and the one-off stretch from `from` until `until`.
 */
export function quietStretches(hours: QuietHours, zone: string, from: Date, to: Date): Interval[] {
  const week = expandWeekly(hours.weekly, zone, from, to);
  return hours.until === null || hours.until <= from
    ? week
    : merge([...week, { from, to: hours.until }]);
}

/**
 * The quiet stretch in force at `at`, or null when the person is not quiet. A one-off stretch counts
 * from `at`, since when it was set does not matter.
 */
export function quietAt(hours: QuietHours, zone: string, at: Date): Interval | null {
  // A window lasts at most a day, so one either side finds every window that holds `at`.
  const week = expandWeekly(
    hours.weekly,
    zone,
    new Date(at.getTime() - DAY_MS),
    new Date(at.getTime() + DAY_MS),
  );
  const stretches =
    hours.until === null || hours.until <= at
      ? week
      : merge([...week, { from: at, to: hours.until }]);
  return stretches.find((stretch) => stretch.from <= at && at < stretch.to) ?? null;
}

/** Stretches sorted by start, with touching or overlapping ones joined. */
function merge(stretches: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const stretch of [...stretches].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    const previous = merged.at(-1);
    if (previous !== undefined && stretch.from <= previous.to) {
      if (stretch.to > previous.to) previous.to = stretch.to;
    } else {
      merged.push({ ...stretch });
    }
  }
  return merged;
}

/**
 * When "until morning" ends: the end of the quiet window in force, else of the next window to begin
 * within a day, else the next 08:00 in `zone`. The one-off stretch is left out: it is what this
 * replaces.
 */
export function untilMorning(hours: QuietHours, zone: string, now: Date): Date {
  const week = { ...hours, until: null };
  const ahead = quietStretches(week, zone, now, new Date(now.getTime() + DAY_MS)).find(
    (stretch) => stretch.to > now,
  );
  if (ahead !== undefined) return ahead.to;
  const today = localDate(now, zone);
  const morning = localToInstant(today, MORNING, zone);
  return morning > now ? morning : localToInstant(addDays(today, 1), MORNING, zone);
}

/** Whether a notification of this kind and reason rings through quiet hours when the switch is on. */
export function ringsInQuiet(kind: NotificationKind | string, reason: string | null): boolean {
  return (
    kind === 'printer_warning' &&
    reason !== null &&
    (QUIET_DANGER_CONDITIONS as readonly string[]).includes(reason)
  );
}
