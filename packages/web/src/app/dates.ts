import { useLingui } from '@lingui/react';
import { useMemo } from 'react';
import { useTimeZone } from './settings.ts';

/**
 * What `formats` found per zone. Every component that shows a time asks; building a date format is
 * slow enough on a phone that a page of them paid for it in every one.
 */
const knownZones = new Map<string, boolean>();

/** Whether this browser can format times in `zone`. */
function formats(zone: string): boolean {
  const known = knownZones.get(zone);
  if (known !== undefined) return known;
  let result: boolean;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    result = true;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    result = false;
  }
  knownZones.set(zone, result);
  return result;
}

/** A calendar day as "2026-10-26", for grouping by day. */
export type DayKey = string;

/**
 * Dates and times in the app language and the user's effective time zone (spec 5.1.7), so every
 * time on screen reads the same whatever zone the browser is in.
 */
export function useDates() {
  const { i18n } = useLingui();
  const setting = useTimeZone();
  // A zone the server accepts may still be unknown to an older browser; its own zone is then the
  // best guess, rather than a page that cannot render.
  const timeZone = useMemo(
    () => (setting !== undefined && formats(setting) ? setting : undefined),
    [setting],
  );
  const zoned = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions =>
    timeZone === undefined ? options : { ...options, timeZone };
  return {
    format(at: Date, options: Intl.DateTimeFormatOptions): string {
      return i18n.date(at, zoned(options));
    },
    /** "14:20". */
    time(at: Date): string {
      return i18n.date(at, zoned({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
    },
    /** A calendar day from `day`, such as "26 October"; the day itself needs no zone. */
    calendarDay(day: DayKey, options: Intl.DateTimeFormatOptions): string {
      return i18n.date(new Date(`${day}T12:00:00Z`), { ...options, timeZone: 'UTC' });
    },
    /** The moment a wall-clock time such as "17:00" comes on `day` in the user's zone. */
    instant(day: DayKey, time: string): Date {
      return zonedInstant(day, time, timeZone);
    },
    /** The day `at` falls on in the user's zone. */
    day(at: Date): DayKey {
      // The Canadian English format is the ISO date.
      return new Intl.DateTimeFormat(
        'en-CA',
        zoned({ year: 'numeric', month: '2-digit', day: '2-digit' }),
      ).format(at);
    },
  };
}

/** The day after `day`, by the calendar. */
export function dayAfter(day: DayKey): DayKey {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

/** How far the wall clock in `timeZone` is ahead of UTC at `at`, in milliseconds. */
function zoneOffsetMs(at: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    ...(timeZone === undefined ? {} : { timeZone }),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((candidate) => candidate.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - Math.floor(at / 1000) * 1000;
}

/**
 * The moment the wall clock in `timeZone` (the browser's when undefined) shows `time` ("17:00") on
 * `day`.
 */
export function zonedInstant(day: DayKey, time: string, timeZone: string | undefined): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(year, month - 1, date, hours, minutes);
  // The offset at the first guess may be on the other side of a clock change; a second pass settles it.
  const first = wall - zoneOffsetMs(wall, timeZone);
  return new Date(wall - zoneOffsetMs(first, timeZone));
}

/** The day before `day`, by the calendar. */
export function dayBefore(day: DayKey): DayKey {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10);
}
