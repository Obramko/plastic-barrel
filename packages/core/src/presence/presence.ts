import type { WeeklyStretch } from '../local-time.ts';
import { addDays, expandWeekly, localDate, localToInstant } from '../local-time.ts';
import type { Presence, PresenceChange, WeeklyBreak, WeeklyFreeHours } from './model.ts';

const DAY_MS = 86_400_000;

/**
 * What presence is built from at one location (scheduler spec 4.1, 4.1a, 4.1b): staffed hours, each
 * person's weekly schedule and its breaks, date exceptions and the changes announced so far.
 */
export interface ScheduleInput {
  locationId: string;
  zone: string;
  /** Staffed hours: someone is there, without saying who (spec 4.1a). */
  hours: WeeklyStretch[];
  /** Breaks in the staffed hours (spec 4.1b); none when left out. */
  hoursBreaks?: WeeklyBreak[];
  /** Hours of the staffed hours in which someone has time for hassle plates (spec 17.4). */
  hoursFree?: WeeklyFreeHours[];
  /** Only people with `mayOperate` make presence (I13). */
  people: Array<{
    userId: string;
    weekly: WeeklyStretch[];
    /** Breaks in their week (spec 4.1b); none when left out. */
    breaks?: WeeklyBreak[];
    /** The hours of their week in which they have time for hassle plates (spec 17.4). */
    freeHours?: WeeklyFreeHours[];
    mayOperate: boolean;
  }>;
  /**
   * Local dates ("YYYY-MM-DD") in the location's zone. `userId` null is the staffed hours. `off`
   * removes the stretches that start that day; `present` adds one from `from` to `to` ("HH:MM"),
   * and adds nothing without both. With `instead` it takes the place of the stretches that start
   * that day, and their breaks; `latest` ("HH:MM") is its flexible end (shift-end spec 2).
   */
  exceptions: Array<{
    userId: string | null;
    date: string;
    kind: 'off' | 'present';
    from?: string;
    to?: string;
    latest?: string;
    instead?: boolean;
  }>;
  /** In the order they were said; each applies as of `saidAt`, or of `now` without one. */
  changes: Array<PresenceChange & { saidAt?: Date }>;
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

/** What is left of `spans` once every one of `cuts` is taken out of them. */
function without(spans: Span[], cuts: Span[]): Span[] {
  let left = spans;
  for (const cut of cuts) {
    left = left.flatMap((span) => {
      if (span.to <= cut.from || span.from >= cut.to) return [span];
      const pieces: Span[] = [];
      if (span.from < cut.from) pieces.push({ from: span.from, to: cut.from });
      if (cut.to < span.to) pieces.push({ from: cut.to, to: span.to });
      return pieces;
    });
  }
  return left;
}

/** Where `spans` and `others` overlap. */
function within(spans: Span[], others: Span[]): Span[] {
  return spans.flatMap((span) =>
    others
      .map((other) => ({ from: Math.max(span.from, other.from), to: Math.min(span.to, other.to) }))
      .filter((piece) => piece.to > piece.from),
  );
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

/** The stretch with its end moved, so its flexible end no longer holds (shift-end spec 2.4). */
function endMoved(p: Presence, to: Date): Presence {
  const { latestEnd: _known, ...rest } = p;
  return { ...rest, to };
}

/** A piece of `p` from `from` to `to`: it keeps the flexible end only when it ends where `p` ends. */
function pieceOf(p: Presence, from: number, to: number): Presence {
  const piece = to === p.to.getTime() ? { ...p } : endMoved(p, p.to);
  return { ...piece, from: new Date(from), to: new Date(to) };
}

/** The span a `coming` adds: one whose `to` equals its `from` lasts `dropInS`. */
function comingSpan(change: { from: Date; to: Date }, dropInS: number): Span {
  const from = change.from.getTime();
  const to = change.to.getTime();
  return { from, to: to === from ? from + dropInS * 1000 : to };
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
        ...mine.map((p) => (p === current ? endMoved(p, change.until) : p)),
      ]);
    }
    case 'leave_at': {
      const current = mine.find((p) => p.from <= change.at && change.at < p.to);
      if (current === undefined) return ordered(presence);
      return ordered([...others, ...mine.map((p) => (p === current ? endMoved(p, change.at) : p))]);
    }
    case 'not_coming':
      return ordered([
        ...others,
        ...mine.flatMap((p) => {
          if (p.to <= change.from || p.from >= change.to) return [p];
          const pieces: Presence[] = [];
          if (p.from < change.from) pieces.push(endMoved(p, change.from));
          if (change.to < p.to) pieces.push({ ...p, from: change.to });
          return pieces;
        }),
      ]);
    case 'free':
    case 'busy':
      return ordered(presence);
    case 'coming': {
      const spans = merge([
        ...mine.map((p) => ({ from: p.from.getTime(), to: p.to.getTime() })),
        comingSpan(change, dropInS),
      ]);
      // A stretch that still ends where it did keeps its flexible end.
      const latestOf = (to: number) =>
        mine.find((p) => p.to.getTime() === to && p.latestEnd !== undefined)?.latestEnd;
      return ordered([
        ...others,
        ...spans.map((span) => {
          const latestEnd = latestOf(span.to);
          const one = stretch(new Date(span.from), new Date(span.to));
          return latestEnd === undefined ? one : { ...one, latestEnd };
        }),
      ]);
    }
  }
}

/**
 * One owner's stretches in `from`..`to`: the weekly ones minus the `off` days, plus the `present`
 * ones. The breaks are returned apart, as the pauses inside the weekly stretches (spec 4.1b), so
 * that a change sees a day with a lunch break as one shift and the pauses are cut out after it.
 */
function expandOwner(
  input: ScheduleInput,
  userId: string | null,
  weekly: WeeklyStretch[],
  breaks: WeeklyBreak[],
  from: Date,
  to: Date,
): { presence: Presence[]; pauses: Span[] } {
  const exceptions = input.exceptions.filter((e) => e.userId === userId);
  // Other hours on a date take the place of the week's stretches that start on it.
  const off = new Set(
    exceptions.filter((e) => e.kind === 'off' || e.instead === true).map((e) => e.date),
  );
  const weeklySpans: Span[] = [];
  /** The flexible end of each weekly stretch, by the instant it ends (shift-end spec 2). */
  const latestAt = new Map<number, number>();
  // Each stretch on its own, so an `off` day removes just the stretches that start on it.
  for (const one of weekly) {
    for (const span of expandWeekly([one], input.zone, from, to)) {
      const date = localDate(span.from, input.zone);
      if (off.has(date)) continue;
      weeklySpans.push({ from: span.from.getTime(), to: span.to.getTime() });
      if (one.latest === undefined) continue;
      const latestDate = one.latest <= one.from ? addDays(date, 1) : date;
      const latest = localToInstant(latestDate, one.latest, input.zone).getTime();
      if (latest > span.to.getTime() && latest - span.from.getTime() <= DAY_MS) {
        latestAt.set(span.to.getTime(), Math.max(latest, latestAt.get(span.to.getTime()) ?? 0));
      }
    }
  }
  const present: Span[] = [];
  for (const e of exceptions) {
    if (e.kind !== 'present' || e.from === undefined || e.to === undefined) continue;
    const start = localToInstant(e.date, e.from, input.zone).getTime();
    const endDate = e.to <= e.from ? addDays(e.date, 1) : e.date;
    const end = localToInstant(endDate, e.to, input.zone).getTime();
    if (end > from.getTime() && start < to.getTime()) present.push({ from: start, to: end });
    if (e.latest === undefined) continue;
    const latestDate = e.latest <= e.from ? addDays(e.date, 1) : e.date;
    const latest = localToInstant(latestDate, e.latest, input.zone).getTime();
    if (latest > end && latest - start <= DAY_MS) {
      latestAt.set(end, Math.max(latest, latestAt.get(end) ?? 0));
    }
  }
  // Over the whole reach of the weekly stretches, which are kept whole past `from` and `to`.
  const reachFrom = Math.min(from.getTime(), ...weeklySpans.map((span) => span.from));
  const reachTo = Math.max(to.getTime(), ...weeklySpans.map((span) => span.to));
  const breakSpans = expandWeekly(
    breaks.flatMap((one) => one.days.map((day) => ({ day, from: one.from, to: one.to }))),
    input.zone,
    new Date(reachFrom),
    new Date(reachTo),
  ).map((span) => ({ from: span.from.getTime(), to: span.to.getTime() }));
  return {
    presence: merge([...weeklySpans, ...present]).map((span) => {
      const latest = latestAt.get(span.to);
      return {
        locationId: input.locationId,
        userId,
        from: new Date(span.from),
        to: new Date(span.to),
        ...(latest === undefined ? {} : { latestEnd: new Date(latest) }),
      };
    }),
    pauses: without(within(breakSpans, merge(weeklySpans)), merge(present)),
  };
}

/**
 * A pause inside a person's shift (spec 4.1b): `userId` null is a break of the staffed hours. The
 * person is away during it, as with `not_coming`, and comes back at its end.
 */
export interface PresenceBreak {
  locationId: string;
  userId: string | null;
  from: Date;
  to: Date;
}

/**
 * The presence of a location over `from`..`to`, sorted: the staffed hours (`userId` null) and each
 * operating person's own stretches, then the announced changes in the order they were said, each
 * as of when it was said (`now` for one without `saidAt`), then the weekly breaks (spec 4.1b) cut
 * out of what is left, except where a `coming` covers them. Stretches that reach into the span are
 * kept whole; they are not cut at its ends. Different people's stretches are never merged together.
 * A change by a person who may not operate is dropped (I13), and so is one for another location.
 */
export function presenceFor(input: ScheduleInput, from: Date, to: Date, now: Date): Presence[] {
  return presenceWithBreaks(input, from, to, now).presence;
}

/**
 * `presenceFor` and the breaks that cut it, so a break reads as "on a break until 13:40" rather
 * than as an end of the shift. A break is a weekly one, or a `not_coming` said during a stretch
 * and lying inside it ("Break until…", spec 4.2); either counts only where the owner's presence
 * starts again at its end. Breaks of one owner that overlap or touch are one break.
 */
export function presenceWithBreaks(
  input: ScheduleInput,
  from: Date,
  to: Date,
  now: Date,
): { presence: Presence[]; breaks: PresenceBreak[] } {
  const silenced = new Set(input.people.filter((p) => !p.mayOperate).map((p) => p.userId));
  const owners = [
    { userId: null, ...expandOwner(input, null, input.hours, input.hoursBreaks ?? [], from, to) },
    ...input.people
      .filter((p) => p.mayOperate)
      .map((p) => ({
        userId: p.userId,
        ...expandOwner(input, p.userId, p.weekly, p.breaks ?? [], from, to),
      })),
  ];
  let presence = owners.flatMap((owner) => owner.presence);
  const coming = new Map<string | null, Span[]>();
  const oneOff = new Map<string | null, Span[]>();
  const add = (spans: Map<string | null, Span[]>, userId: string | null, span: Span) =>
    spans.set(userId, [...(spans.get(userId) ?? []), span]);
  for (const change of input.changes) {
    if (change.locationId !== input.locationId) continue;
    if (change.userId !== null && silenced.has(change.userId)) continue;
    const saidAt = change.saidAt ?? now;
    if (change.kind === 'not_coming') {
      const inside = presence.some(
        (p) =>
          p.userId === change.userId &&
          p.locationId === change.locationId &&
          p.from <= saidAt &&
          saidAt < p.to &&
          p.from <= change.from &&
          change.to < p.to,
      );
      if (inside)
        add(oneOff, change.userId, { from: change.from.getTime(), to: change.to.getTime() });
    }
    presence = applyPresenceChange(presence, change, saidAt, input.dropInS);
    if (change.kind === 'coming') add(coming, change.userId, comingSpan(change, input.dropInS));
  }
  const pausesOf = new Map<string | null, Span[]>();
  for (const owner of owners) {
    const pauses = without(owner.pauses, coming.get(owner.userId) ?? []);
    pausesOf.set(owner.userId, pauses);
    if (pauses.length === 0) continue;
    const own = (p: Presence) => p.userId === owner.userId && p.locationId === input.locationId;
    presence = [
      ...presence.filter((p) => !own(p)),
      ...presence
        .filter(own)
        .flatMap((p) =>
          without([{ from: p.from.getTime(), to: p.to.getTime() }], pauses).map((span) =>
            pieceOf(p, span.from, span.to),
          ),
        ),
    ];
  }
  const breaks = owners.flatMap((owner) => {
    const own = merge(
      presence
        .filter((p) => p.userId === owner.userId && p.locationId === input.locationId)
        .map((p) => ({ from: p.from.getTime(), to: p.to.getTime() })),
    );
    const candidates = merge([
      ...(pausesOf.get(owner.userId) ?? []),
      ...(oneOff.get(owner.userId) ?? []),
    ]);
    return without(candidates, own)
      .filter((span) => span.to > span.from && own.some((p) => p.from === span.to))
      .map((span) => ({
        locationId: input.locationId,
        userId: owner.userId,
        from: new Date(span.from),
        to: new Date(span.to),
      }));
  });
  return {
    presence: ordered(presence).filter((p) => p.to > from && p.from < to),
    breaks: ordered(breaks).filter((b) => b.to > from && b.from < to),
  };
}

/**
 * A span during which someone has time for hassle plates (scheduler spec 17.4): a person said so,
 * or their weekly schedule does. `userId` null is the staffed hours.
 */
export interface FreeMark {
  locationId: string;
  userId: string | null;
  from: Date;
  to: Date;
}

/**
 * The free time at the location over `from`..`to` (scheduler spec 17.4). It starts from the free
 * hours of the weekly schedules, a person's and the staffed hours'. The `free` and `busy` changes
 * then apply in the order they were said: `free` adds its span; `busy` takes away everything said
 * free from its `at` on, and the rest of the weekly free hours it falls in, so the next day's
 * hours hold again. A person who may not operate marks nothing (I13). The marks do not add
 * presence: `markFree` applies them to the stretches someone is there.
 */
export function freeMarks(
  input: Pick<ScheduleInput, 'locationId' | 'zone' | 'people' | 'changes' | 'hoursFree'>,
  from: Date,
  to: Date,
): FreeMark[] {
  const silenced = new Set(input.people.filter((p) => !p.mayOperate).map((p) => p.userId));
  const expand = (hours: WeeklyFreeHours[]): Span[] =>
    expandWeekly(
      hours.flatMap((one) => one.days.map((day) => ({ day, from: one.from, to: one.to }))),
      input.zone,
      from,
      to,
    ).map((span) => ({ from: span.from.getTime(), to: span.to.getTime() }));
  const weekly = new Map<string | null, Span[]>([[null, expand(input.hoursFree ?? [])]]);
  for (const person of input.people) {
    if (person.mayOperate) weekly.set(person.userId, expand(person.freeHours ?? []));
  }
  const said = new Map<string, Span[]>();
  for (const change of input.changes) {
    if (change.locationId !== input.locationId || silenced.has(change.userId ?? '')) continue;
    if (change.kind === 'free') {
      const own = said.get(change.userId) ?? [];
      const span = { from: change.from.getTime(), to: change.to.getTime() };
      said.set(change.userId, merge([...own, span]));
    } else if (change.kind === 'busy') {
      const at = change.at.getTime();
      said.set(change.userId, without(said.get(change.userId) ?? [], [{ from: at, to: Infinity }]));
      weekly.set(
        change.userId,
        (weekly.get(change.userId) ?? []).map((span) =>
          span.from <= at && at < span.to ? { from: span.from, to: at } : span,
        ),
      );
    }
  }
  const owners = new Set<string | null>([...weekly.keys(), ...said.keys()]);
  return [...owners].flatMap((userId) =>
    merge([...(weekly.get(userId) ?? []), ...(userId === null ? [] : (said.get(userId) ?? []))])
      .filter((span) => span.to > span.from)
      .map((span) => ({
        locationId: input.locationId,
        userId,
        from: new Date(span.from),
        to: new Date(span.to),
      })),
  );
}

/**
 * The presence with each person's stretches split where their free marks begin and end, the
 * pieces inside a mark set `free` (scheduler spec 17.4). The staffed hours are split by their own
 * marks, those without a user; the windows the stretches make are the same as before.
 */
export function markFree(presence: Presence[], marks: FreeMark[]): Presence[] {
  return ordered(
    presence.flatMap((p) => {
      const cuts = marks
        .filter((m) => m.userId === p.userId && m.locationId === p.locationId)
        .map((m) => ({ from: m.from.getTime(), to: m.to.getTime() }));
      if (cuts.length === 0) return [p];
      const whole = [{ from: p.from.getTime(), to: p.to.getTime() }];
      const piece = (span: Span, free: boolean): Presence => ({
        ...pieceOf(p, span.from, span.to),
        ...(free ? { free: true } : {}),
      });
      return [
        ...without(whole, cuts).map((span) => piece(span, false)),
        ...within(whole, merge(cuts)).map((span) => piece(span, true)),
      ];
    }),
  );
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
