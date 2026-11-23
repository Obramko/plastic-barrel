import type { Decision, SchedulerInput } from '../scheduler/model.ts';
import { visitForecast } from '../visits/forecast.ts';
import { windowsOf } from '../visits/visits.ts';
import type { Presence } from './model.ts';

/**
 * A person on site whose end is flexible and not known yet, and whose answer could keep someone at
 * the location longer (shift-end spec 3.1).
 */
export interface OpenEnd {
  userId: string;
  locationId: string;
  /** `E`: when the location's window ends if the person leaves at their own end (spec 3.2). */
  earliestEnd: Date;
  /** The latest the person may stay (spec 2.1). */
  latestEnd: Date;
}

/** One answer the question offers: stay until `until`, and the printers the visit then clears. */
export interface EndChoice {
  until: Date;
  /** The printers of the visit that ends at `until`; empty for `E` itself. */
  printerIds: string[];
}

/** At most this many times are offered (spec 6.3). */
export const MAX_END_CHOICES = 5;
/** Choices are rounded up to this many minutes (spec 6.1). */
const ROUND_MS = 5 * 60_000;

/** Decides for an input; the engine's `decide` in the product, a stand-in in tests. */
export type DecideFn = (input: SchedulerInput) => Decision[];

/** The stretch the person is in now, if it has a flexible end. */
function currentStretch(input: SchedulerInput, end: Pick<OpenEnd, 'userId' | 'locationId'>) {
  const now = input.now.getTime();
  return input.presence.find(
    (p) =>
      p.userId === end.userId &&
      p.locationId === end.locationId &&
      p.latestEnd !== undefined &&
      p.from.getTime() <= now &&
      now < p.to.getTime(),
  );
}

/**
 * The open ends at every location (spec 3.1, 3.2): each person on site now in a stretch with a
 * flexible end, with `E` worked out from everyone else's presence there, when `E` is earlier than
 * the latest end. `closed` says whose question of the day is closed (spec 7.1, 7.3).
 */
export function openEnds(
  input: Pick<SchedulerInput, 'now' | 'presence'>,
  closed: (userId: string, locationId: string) => boolean = () => false,
): OpenEnd[] {
  const now = input.now.getTime();
  const found: OpenEnd[] = [];
  for (const stretch of input.presence) {
    const { userId, latestEnd } = stretch;
    if (userId === null || latestEnd === undefined) continue;
    if (stretch.from.getTime() > now || now >= stretch.to.getTime()) continue;
    if (closed(userId, stretch.locationId)) continue;
    const others = input.presence.filter(
      (p) => p.locationId === stretch.locationId && p !== stretch,
    );
    const holding = windowsOf(others).find(
      (window) => window.from <= stretch.to && stretch.to <= window.to,
    );
    const earliestEnd = holding !== undefined && holding.to > stretch.to ? holding.to : stretch.to;
    if (earliestEnd >= latestEnd) continue;
    found.push({ userId, locationId: stretch.locationId, earliestEnd, latestEnd });
  }
  return found;
}

/**
 * The input with the person staying until `end` (spec 3.3): their current stretch ends then when
 * that is later than its own end. Everyone else, other open ends included, keeps their own end.
 */
export function withEnd(input: SchedulerInput, end: OpenEnd, until: Date): SchedulerInput {
  const current = currentStretch(input, end);
  if (current === undefined) return input;
  const presence = input.presence.map((p): Presence => {
    if (p !== current) return p;
    const { latestEnd: _open, ...rest } = p;
    return until > p.to ? { ...rest, to: until } : rest;
  });
  return { ...input, presence };
}

/** Whether two decisions for one printer start different things (spec 4.1). */
function differs(a: Decision, b: Decision): boolean {
  if (a.kind !== b.kind) return true;
  if (a.kind === 'start' && b.kind === 'start') return a.chosen.plateId !== b.chosen.plateId;
  return false;
}

/**
 * The printers of the location whose decision changes with the answer (spec 4.1): decided once with
 * the person leaving at `E` (`early`, the decisions of the input as it is) and once with them staying
 * until their latest end.
 */
export function endDependence(
  input: SchedulerInput,
  end: OpenEnd,
  early: Decision[],
  decideFn: DecideFn,
): string[] {
  const here = new Set(
    input.printers.filter((p) => p.locationId === end.locationId).map((p) => p.id),
  );
  const late = new Map(
    decideFn(withEnd(input, end, end.latestEnd)).map((decision) => [decision.printerId, decision]),
  );
  return early
    .filter((decision) => here.has(decision.printerId))
    .filter((decision) => {
      const other = late.get(decision.printerId);
      return other !== undefined && differs(decision, other);
    })
    .map((decision) => decision.printerId);
}

const roundUp = (at: Date) => new Date(Math.ceil(at.getTime() / ROUND_MS) * ROUND_MS);

/**
 * The times the question offers (spec 6.1 to 6.3, 6.5): `E` first, then the end of each visit's walk
 * in the plan where the person stays until their latest end, for the visits called after `E` and
 * done by the latest end, rounded up to 5 minutes. With more than `MAX_END_CHOICES`, `E` and the
 * last stay, and between them the visits that clear the most printers, the earlier on a tie. Empty
 * when no visit lies between `E` and the latest end.
 */
export function endChoices(input: SchedulerInput, end: OpenEnd, decideFn: DecideFn): EndChoice[] {
  const late = withEnd(input, end, end.latestEnd);
  const forecast = visitForecast(late, decideFn(late));
  const visits =
    forecast.locations.find((location) => location.locationId === end.locationId)?.visits ?? [];
  const byTime = new Map<number, string[]>();
  for (const visit of visits) {
    if (visit.at <= end.earliestEnd || visit.printers.length === 0) continue;
    const done = Math.max(...visit.printers.map((p) => p.doneAt.getTime()));
    if (done > end.latestEnd.getTime()) continue;
    const until = roundUp(new Date(done)).getTime();
    byTime.set(until, [...(byTime.get(until) ?? []), ...visit.printers.map((p) => p.printerId)]);
  }
  const stays = [...byTime]
    .map(([until, printerIds]) => ({ until: new Date(until), printerIds }))
    .sort((a, b) => a.until.getTime() - b.until.getTime());
  const last = stays.at(-1);
  if (last === undefined) return [];
  const between = stays
    .slice(0, -1)
    .sort(
      (a, b) => b.printerIds.length - a.printerIds.length || a.until.getTime() - b.until.getTime(),
    )
    .slice(0, MAX_END_CHOICES - 2)
    .sort((a, b) => a.until.getTime() - b.until.getTime());
  return [{ until: end.earliestEnd, printerIds: [] }, ...between, last];
}

/**
 * What the farm knows of the questions about the end of a shift (shift-end spec 4, 5): whose
 * question of the day is closed, and until when the farm waits for a person's answer.
 */
export interface ShiftEndGate {
  closed(userId: string, locationId: string, now: Date): boolean;
  /** The end of the wait for the person's answer; null, or a time past, when the farm does not wait. */
  waitsFor(userId: string, locationId: string, now: Date): Date | null;
}

/** An open end with what the active scheduler makes of it (shift-end spec 3, 4.1, 6). */
export interface ShiftEndView extends OpenEnd {
  /** The ready printers of the location whose decision depends on the answer. */
  dependent: string[];
  /** The times the question offers; empty when there is nothing to offer (spec 6.5). */
  choices: EndChoice[];
  /** Until when the dependent printers wait for the answer; null when they do not. */
  waitsUntil: Date | null;
}

/**
 * The open ends of the input (spec 3), each with the printers whose decision changes with the
 * answer, the choices, and the wait the gate says is running. `early` are the decisions of the
 * input as it is, and `decideFn` decides for the input with another end: the active scheduler's.
 */
export function shiftEndViews(
  input: SchedulerInput,
  early: Decision[],
  decideFn: DecideFn,
  gate: ShiftEndGate,
): ShiftEndView[] {
  const now = input.now;
  return openEnds(input, (userId, locationId) => gate.closed(userId, locationId, now)).map(
    (end) => {
      const until = gate.waitsFor(end.userId, end.locationId, now);
      return {
        ...end,
        dependent: endDependence(input, end, early, decideFn),
        choices: endChoices(input, end, decideFn),
        waitsUntil: until !== null && until > now ? until : null,
      };
    },
  );
}
