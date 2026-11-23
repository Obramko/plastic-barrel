import type { SchedulerInput } from '../scheduler/model.ts';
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

/** What the visit forecast takes besides the input: the print blocks in force and how they call. */
export type EndForecastOptions = NonNullable<Parameters<typeof visitForecast>[1]>;

const roundUp = (at: Date) => new Date(Math.ceil(at.getTime() / ROUND_MS) * ROUND_MS);

/**
 * The times the question offers (spec 6.1 to 6.3, 6.5): `E` first, then the end of each visit's walk
 * in the visit forecast where the person stays until their latest end, for the visits called after
 * `E` and done by the latest end, rounded up to 5 minutes. With more than `MAX_END_CHOICES`, `E` and
 * the last stay, and between them the visits that clear the most printers, the earlier on a tie.
 * Empty when no visit lies between `E` and the latest end. No scheduler plans starts now, so the
 * forecast clears the printers that print, pause or wait for a check (rethink stage 2).
 */
export function endChoices(
  input: SchedulerInput,
  end: OpenEnd,
  options: EndForecastOptions = {},
): EndChoice[] {
  const forecast = visitForecast(withEnd(input, end, end.latestEnd), options);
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

/** Whose question about the end of today's shift is closed (shift-end spec 7.1, 7.3). */
export interface ShiftEndGate {
  closed(userId: string, locationId: string, now: Date): boolean;
}

/** An open end with the times its question offers (shift-end spec 3, 6). */
export interface ShiftEndView extends OpenEnd {
  /** The printers of the visits the choices stand for: those the answer keeps someone for. */
  dependent: string[];
  /** The times the question offers; empty when there is nothing to offer (spec 6.5). */
  choices: EndChoice[];
}

/**
 * The open ends of the input (spec 3) whose question the gate has not closed, each with its choices
 * and the printers those choices clear. Nobody waits for the answer: no decision depends on it while
 * no scheduler decides (rethink stage 2).
 */
export function shiftEndViews(
  input: SchedulerInput,
  gate: ShiftEndGate,
  options: EndForecastOptions = {},
): ShiftEndView[] {
  const now = input.now;
  return openEnds(input, (userId, locationId) => gate.closed(userId, locationId, now)).map(
    (end) => {
      const choices = endChoices(input, end, options);
      return {
        ...end,
        dependent: [...new Set(choices.flatMap((choice) => choice.printerIds))],
        choices,
      };
    },
  );
}
