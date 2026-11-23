/** A span between two instants. */
export interface Interval {
  from: Date;
  to: Date;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let format = formatters.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(zone, format);
  }
  return format;
}

/** Wall clocks already worked out, by zone and minute: formatting a date is slow. */
const walls = new Map<string, number>();
const MAX_WALLS = 50_000;

/** The wall clock of `zone` at the epoch milliseconds `ms`, as if it were UTC, to the minute. */
function wallAt(ms: number, zone: string): number {
  const minute = Math.floor(ms / MINUTE_MS);
  const key = `${zone}|${minute}`;
  const known = walls.get(key);
  if (known !== undefined) return known;
  const parts = formatter(zone).formatToParts(minute * MINUTE_MS);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  if (walls.size >= MAX_WALLS) walls.clear();
  walls.set(key, wall);
  return wall;
}

/** How far `zone` is ahead of UTC at `ms`, in milliseconds. */
function offsetAt(ms: number, zone: string): number {
  return wallAt(ms, zone) - (ms - (((ms % MINUTE_MS) + MINUTE_MS) % MINUTE_MS));
}

/** Epoch milliseconds of midnight UTC on a "YYYY-MM-DD" date. */
function dateMs(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function dateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The instant of a wall time in `zone` (H14). A wall time that does not exist, inside a spring
 * changeover, resolves to the first instant after the gap; an ambiguous one, inside an autumn
 * changeover, resolves to its first occurrence.
 */
export function localToInstant(date: string, hhmm: string, zone: string): Date {
  const [hours, minutes] = hhmm.split(':').map(Number);
  const wall = dateMs(date) + ((hours ?? 0) * 60 + (minutes ?? 0)) * MINUTE_MS;
  // The offsets in force a day either side cover both sides of any changeover near the wall time.
  const before = offsetAt(wall - DAY_MS, zone);
  const after = offsetAt(wall + DAY_MS, zone);
  const valid = [wall - before, wall - after]
    .filter((ms) => wallAt(ms, zone) === wall)
    .sort((a, b) => a - b);
  const first = valid[0];
  if (first !== undefined) return new Date(first);
  // A gap: the changeover lies between these two instants. Find its first minute.
  let low = wall - Math.max(before, after);
  let high = wall - Math.min(before, after);
  while (high - low > MINUTE_MS) {
    const middle = low + Math.floor((high - low) / 2 / MINUTE_MS) * MINUTE_MS;
    if (offsetAt(middle, zone) === after) high = middle;
    else low = middle;
  }
  return new Date(high);
}

/** The local date, "YYYY-MM-DD", of an instant in `zone`. */
export function localDate(at: Date, zone: string): string {
  return dateOf(wallAt(at.getTime(), zone));
}

/** The ISO weekday of a "YYYY-MM-DD" date: 1 is Monday, 7 is Sunday. */
export function isoWeekday(date: string): number {
  return ((new Date(dateMs(date)).getUTCDay() + 6) % 7) + 1;
}

/** The date `days` after a "YYYY-MM-DD" date. */
export function addDays(date: string, days: number): string {
  return dateOf(dateMs(date) + days * DAY_MS);
}

/**
 * The stretches of a weekly schedule that reach into `from`..`to`, as instants, sorted, with
 * touching or overlapping ones merged. Wall times follow `zone`, so a night that loses an hour to
 * daylight saving is an hour shorter and is never split (H14).
 */
export function expandWeekly(
  stretches: WeeklyStretch[],
  zone: string,
  from: Date,
  to: Date,
): Interval[] {
  if (stretches.length === 0 || to <= from) return [];
  const found: Array<{ from: number; to: number }> = [];
  const last = addDays(localDate(to, zone), 1);
  for (let date = addDays(localDate(from, zone), -1); date <= last; date = addDays(date, 1)) {
    const day = isoWeekday(date);
    for (const stretch of stretches) {
      if (stretch.day !== day) continue;
      const start = localToInstant(date, stretch.from, zone).getTime();
      const endDate = stretch.to <= stretch.from ? addDays(date, 1) : date;
      const end = localToInstant(endDate, stretch.to, zone).getTime();
      if (end > from.getTime() && start < to.getTime()) found.push({ from: start, to: end });
    }
  }
  found.sort((a, b) => a.from - b.from);
  const merged: Array<{ from: number; to: number }> = [];
  for (const stretch of found) {
    const previous = merged.at(-1);
    if (previous !== undefined && stretch.from <= previous.to) {
      previous.to = Math.max(previous.to, stretch.to);
    } else {
      merged.push({ ...stretch });
    }
  }
  return merged.map((stretch) => ({ from: new Date(stretch.from), to: new Date(stretch.to) }));
}

/** One weekly stretch in a location's local time (scheduler spec 4.1, 5.2). */
export interface WeeklyStretch {
  /** ISO weekday the stretch starts on: 1 is Monday, 7 is Sunday. */
  day: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM"; at or before `from` it ends the next day. */
  to: string;
  /**
   * A flexible end (shift-end spec 2): the person may stay until this local "HH:MM", within 24
   * hours of `from`. The planner plans with `to`; this only bounds the question until when.
   */
  latest?: string;
}
