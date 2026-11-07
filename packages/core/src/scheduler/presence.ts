import type { Presence, PresenceChange, WeeklyStretch } from './model.ts';
import { addDays, expandWeekly, localDate, localToInstant } from './time.ts';

/**
 * What presence is built from at one location (scheduler spec 4.1, 4.1a): staffed hours, each
 * person's weekly schedule, date exceptions and the changes announced so far.
 */
export interface ScheduleInput {
  locationId: string;
  zone: string;
  /** Staffed hours: someone is there, without saying who (spec 4.1a). */
  hours: WeeklyStretch[];
  /** Only people with `mayOperate` make presence (I13). */
  people: Array<{ userId: string; weekly: WeeklyStretch[]; mayOperate: boolean }>;
  /**
   * Local dates ("YYYY-MM-DD") in the location's zone. `userId` null is the staffed hours. `off`
   * removes the stretches that start that day; `present` adds one from `from` to `to` ("HH:MM"),
   * and adds nothing without both.
   */
  exceptions: Array<{
    userId: string | null;
    date: string;
    kind: 'off' | 'present';
    from?: string;
    to?: string;
  }>;
  /** In the order they were said. */
  changes: PresenceChange[];
  /** How long a drop-in lasts when the person gives no length (spec 4.2). */
  dropInS: number;
}

interface Span {
  from: number;
  to: number;
}

/** The spans sorted, with the ones that overlap or touch merged. */
function merge(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last !== undefined && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

/** Earliest first; staffed hours before people on a tie. */
function ordered(presence: Presence[]): Presence[] {
  return presence
    .filter((p) => p.to > p.from)
    .sort(
      (a, b) =>
        a.from.getTime() - b.from.getTime() ||
        a.to.getTime() - b.to.getTime() ||
        (a.userId ?? '').localeCompare(b.userId ?? ''),
    );
}

/**
 * Applies one announced change to the presence of a location (scheduler spec 4.2). Only the
 * stretches of the person who spoke (`userId` null: the staffed hours) at the change's location
 * change; everyone else's stay as they were. `now` is when it was said; `dropInS` is the length of
 * a `coming` that gives none: one whose `to` equals its `from` means "I'll drop by".
 */
export function applyPresenceChange(
  presence: Presence[],
  change: PresenceChange,
  now: Date,
  dropInS: number,
): Presence[] {
  const own = (p: Presence) => p.userId === change.userId && p.locationId === change.locationId;
  const others = presence.filter((p) => !own(p));
  const mine = presence.filter(own);
  const stretch = (from: Date, to: Date): Presence => ({
    locationId: change.locationId,
    userId: change.userId,
    from,
    to,
  });
  switch (change.kind) {
    case 'stay_until': {
      // The stretch they are in now; said outside one, it starts a new stretch.
      const current = mine.find((p) => p.from <= now && now <= p.to);
      if (current === undefined) return ordered([...presence, stretch(now, change.until)]);
      return ordered([
        ...others,
        ...mine.map((p) => (p === current ? { ...p, to: change.until } : p)),
      ]);
    }
    case 'leave_at': {
      const current = mine.find((p) => p.from <= change.at && change.at < p.to);
      if (current === undefined) return ordered(presence);
      return ordered([
        ...others,
        ...mine.map((p) => (p === current ? { ...p, to: change.at } : p)),
      ]);
    }
    case 'not_coming':
      return ordered([
        ...others,
        ...mine.flatMap((p) => {
          if (p.to <= change.from || p.from >= change.to) return [p];
          const pieces: Presence[] = [];
          if (p.from < change.from) pieces.push({ ...p, to: change.from });
          if (change.to < p.to) pieces.push({ ...p, from: change.to });
          return pieces;
        }),
      ]);
    case 'coming': {
      const to =
        change.to.getTime() === change.from.getTime()
          ? new Date(change.from.getTime() + dropInS * 1000)
          : change.to;
      const spans = merge([
        ...mine.map((p) => ({ from: p.from.getTime(), to: p.to.getTime() })),
        { from: change.from.getTime(), to: to.getTime() },
      ]);
      return ordered([
        ...others,
        ...spans.map((span) => stretch(new Date(span.from), new Date(span.to))),
      ]);
    }
  }
}

/** One owner's stretches in `from`..`to`: the weekly ones minus the `off` days, plus the `present` ones. */
function expandOwner(
  input: ScheduleInput,
  userId: string | null,
  weekly: WeeklyStretch[],
  from: Date,
  to: Date,
): Presence[] {
  const exceptions = input.exceptions.filter((e) => e.userId === userId);
  const off = new Set(exceptions.filter((e) => e.kind === 'off').map((e) => e.date));
  const spans: Span[] = [];
  // Each stretch on its own, so an `off` day removes just the stretches that start on it.
  for (const one of weekly) {
    for (const span of expandWeekly([one], input.zone, from, to)) {
      if (!off.has(localDate(span.from, input.zone))) {
        spans.push({ from: span.from.getTime(), to: span.to.getTime() });
      }
    }
  }
  for (const e of exceptions) {
    if (e.kind !== 'present' || e.from === undefined || e.to === undefined) continue;
    const start = localToInstant(e.date, e.from, input.zone).getTime();
    const endDate = e.to <= e.from ? addDays(e.date, 1) : e.date;
    const end = localToInstant(endDate, e.to, input.zone).getTime();
    if (end > from.getTime() && start < to.getTime()) spans.push({ from: start, to: end });
  }
  return merge(spans).map((span) => ({
    locationId: input.locationId,
    userId,
    from: new Date(span.from),
    to: new Date(span.to),
  }));
}

/**
 * The presence of a location over `from`..`to`, sorted: the staffed hours (`userId` null) and each
 * operating person's own stretches, then the announced changes in the order they were said, `now`
 * being when each was said. Stretches that reach into the span are kept whole; they are not cut
 * at its ends. Different people's stretches are never merged together. A change by a person who may
 * not operate is dropped (I13), and so is one for another location.
 */
export function presenceFor(input: ScheduleInput, from: Date, to: Date, now: Date): Presence[] {
  const silenced = new Set(input.people.filter((p) => !p.mayOperate).map((p) => p.userId));
  let presence = [
    ...expandOwner(input, null, input.hours, from, to),
    ...input.people
      .filter((p) => p.mayOperate)
      .flatMap((p) => expandOwner(input, p.userId, p.weekly, from, to)),
  ];
  for (const change of input.changes) {
    if (change.locationId !== input.locationId) continue;
    if (change.userId !== null && silenced.has(change.userId)) continue;
    presence = applyPresenceChange(presence, change, now, input.dropInS);
  }
  return ordered(presence).filter((p) => p.to > from && p.from < to);
}

/**
 * Whether the person is on shift at `at`: one of their stretches holds it, or ended no more than
 * `toleranceS` before. The staffed hours are nobody's shift.
 */
export function onShift(
  presence: Presence[],
  userId: string,
  at: Date,
  toleranceS: number,
): boolean {
  return presence.some(
    (p) =>
      p.userId === userId && p.from <= at && at.getTime() <= p.to.getTime() + toleranceS * 1000,
  );
}

/**
 * Whether the location has any schedule to go on (H5): staffed hours, a person's weekly schedule,
 * an exception or an announced change. Without any, its schedule is unknown: no visits.
 */
export function hasPresenceData(input: ScheduleInput): boolean {
  return (
    input.hours.length > 0 ||
    input.people.some((p) => p.weekly.length > 0) ||
    input.exceptions.length > 0 ||
    input.changes.length > 0
  );
}
