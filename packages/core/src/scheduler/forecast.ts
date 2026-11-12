import { leftOutByBlock, type ReadyEntry, type VisitOptions } from '../visit.ts';
import { countsOf } from './candidates.ts';
import { decide } from './decide.ts';
import type {
  Decision,
  RunningPrint,
  RunoutAdvice,
  SchedulerInput,
  SchedulerOrder,
  SchedulerVisit,
  WalkKind,
} from './model.ts';
import { printTimeS } from './print-time.ts';
import { runoutAdvice, runoutAt } from './spools.ts';
import { localDate } from './time.ts';
import { clearedAt, pauseAction, visitsFor } from './visits.ts';

/** What a person does at one printer on a visit, and when it is done (scheduler spec 4.13). */
export interface ForecastPrinter {
  printerId: string;
  readyAt: Date;
  action: WalkKind;
  /** When the person finishes this action in the visit's walk. */
  doneAt: Date;
  /** The plate the printer would take next; the loop fills it in, so the forecast leaves it null. */
  likelyNext: { plateId: string; orderId: string; endsAt: Date } | null;
}

export interface ForecastVisit extends Omit<SchedulerVisit, 'printers'> {
  printers: ForecastPrinter[];
}

/** The planned visits of every location with what each one finds, as of `computedAt` (spec 2.3). */
export interface VisitForecast {
  locations: Array<{ locationId: string; visits: ForecastVisit[] }>;
  /** Runout advice by printer id. */
  advice: Record<string, RunoutAdvice>;
  computedAt: Date;
}

/**
 * The ready times of every printer (scheduler spec 4.3, 4.13): printing and reserved printers and
 * printers about to start are cleared once their plate ends and cools; a paused printer needs a
 * person now (`endsAt` reads as the end if it resumed now, H13), to change its spool when it waits
 * for one and to look at it otherwise; a plate or a check that waits needs
 * a person since `readyAt`. Printers that measure or sit out are left, and so is a busy printer
 * whose end is unknown, and a printer a print block leaves out, as in the next visit (spec 5.12).
 */
function readyOf(
  input: SchedulerInput,
  decisions: Decision[],
  options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): Map<string, ReadyEntry[]> {
  const byLocation = new Map<string, ReadyEntry[]>();
  const add = (locationId: string, entry: ReadyEntry) => {
    const list = byLocation.get(locationId) ?? [];
    list.push(entry);
    byLocation.set(locationId, list);
  };
  const starting = new Set<string>();
  for (const decision of decisions) {
    if (decision.kind !== 'start') continue;
    const printer = input.printers.find((p) => p.id === decision.printerId);
    if (printer === undefined) continue;
    starting.add(printer.id);
    add(printer.locationId, {
      id: printer.id,
      action: 'clear',
      readyAt: new Date(decision.chosen.endsAt.getTime() + printer.coolingS * 1000),
    });
  }
  for (const printer of input.printers) {
    if (starting.has(printer.id)) continue;
    const { state } = printer;
    if (state.kind === 'busy' && state.paused) {
      add(printer.locationId, { id: printer.id, action: pauseAction(state), readyAt: input.now });
      continue;
    }
    if (leftOutByBlock(printer.id, input.now, options)) continue;
    if (state.kind === 'busy') {
      if (Number.isNaN(state.endsAt.getTime())) continue;
      add(printer.locationId, {
        id: printer.id,
        action: 'clear',
        readyAt: new Date(state.endsAt.getTime() + printer.coolingS * 1000),
      });
    } else if (state.kind === 'unavailable') {
      if (state.readyAt === undefined) continue;
      add(printer.locationId, {
        id: printer.id,
        action: state.reason === 'needs_check' ? 'check' : 'clear',
        readyAt: state.readyAt,
      });
    } else if (state.kind === 'reserved') {
      add(printer.locationId, {
        id: printer.id,
        action: 'clear',
        readyAt: new Date(state.endsAt.getTime() + printer.coolingS * 1000),
      });
    }
  }
  return byLocation;
}

/** The visits of one location for the given ready times. */
function visitsAt(
  input: SchedulerInput,
  locationId: string,
  ready: ReadyEntry[],
): SchedulerVisit[] | null {
  return visitsFor({
    presence: input.presence.filter((stretch) => stretch.locationId === locationId),
    farmValues: input.farmValues,
    people: input.people,
    ready,
    lastVisitAt: input.lastVisitAt[locationId] ?? null,
    now: input.now,
  });
}

/**
 * The planned visits per location, each with the printers it will clear or change a spool on and
 * when the walk is done with them (scheduler spec 2.3, 4.13, 10.6). A visit exists only when
 * something is ready, and a location without presence has none. Finishes after the last known
 * window are not listed.
 */
export function visitForecast(
  input: SchedulerInput,
  decisions: Decision[],
  options: {
    /** What busy printers print, with the filament they still need (from M2b), for runout advice. */
    running?: RunningPrint[];
    /** The longest idle time a runout may cause before the advice says to change the spool now. */
    runoutIdleMaxS?: number;
  } & Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'> = {},
): VisitForecast {
  const ready = readyOf(input, decisions, options);
  const locationIds = [...new Set(input.printers.map((printer) => printer.locationId))];
  const locations = locationIds.map((locationId) => ({
    locationId,
    visits: (visitsAt(input, locationId, ready.get(locationId) ?? []) ?? []).map((visit) => ({
      ...visit,
      printers: visit.printers.map((printer) => ({ ...printer, likelyNext: null })),
    })),
  }));
  const advice: Record<string, RunoutAdvice> = {};
  for (const print of options.running ?? []) {
    const printer = input.printers.find((candidate) => candidate.id === print.printerId);
    if (printer === undefined || print.filamentRemainingG === null) continue;
    const leftS = Math.max(0, (print.endsAt.getTime() - input.now.getTime()) / 1000);
    const runout = runoutAt(
      input.now,
      { durationS: leftS, filamentG: print.filamentRemainingG },
      printer.spool?.remainingG ?? null,
    );
    const given = adviceFor(input, printer, runout, ready, options.runoutIdleMaxS ?? 0);
    const { swapAt: _, ...rest } = given;
    advice[printer.id] = rest;
  }
  return { locations, advice, computedAt: input.now };
}

/** How far the runout advice counts idle time when no visit follows a runout (R20). */
const ADVICE_HORIZON_MS = 48 * 3_600_000;

/**
 * The runout advice for one printer whose spool runs out at `runout`: the visit that would swap it
 * is played with the other printers' ready times. With no visit after the runout the idle has no
 * end the forecast sees, so it counts to the horizon.
 */
function adviceFor(
  input: SchedulerInput,
  printer: SchedulerInput['printers'][number],
  runout: Date | null,
  ready: Map<string, ReadyEntry[]>,
  maxIdleS: number,
): RunoutAdvice & { swapAt: Date | null } {
  const swap =
    runout === null
      ? null
      : clearedAt(
          printer.id,
          visitsAt(input, printer.locationId, [
            ...(ready.get(printer.locationId) ?? []).filter((entry) => entry.id !== printer.id),
            { id: printer.id, action: 'spool_change', readyAt: runout },
          ]),
          'spool_change',
        );
  const zone = input.zones[printer.locationId] ?? input.farmZone;
  const given = runoutAdvice({
    runoutAt: runout,
    swapAt: swap?.doneAt ?? null,
    now: input.now,
    maxIdleS,
    avoidRunouts: (input.avoidRunoutsOn[printer.locationId] ?? []).includes(
      localDate(input.now, zone),
    ),
  });
  const idleS = Number.isFinite(given.idleS)
    ? given.idleS
    : runout === null
      ? 0
      : Math.max(0, (input.now.getTime() + ADVICE_HORIZON_MS - runout.getTime()) / 1000);
  return { ...given, idleS, swapAt: swap?.doneAt ?? null };
}

/**
 * Whether to use the spool up or change it before a start (scheduler spec 17.6, main design
 * 4.5.14): the advice for a spool that runs out at `runout` on the printer, with the visit that
 * would swap it (`swapAt`, null when no visit comes within the forecast). `runoutIdleMaxS` is the
 * longest pause allowed; without one the spool is always used up. Null for a printer the input
 * does not hold.
 */
export function runoutAdviceAt(
  input: SchedulerInput,
  printerId: string,
  runout: Date | null,
  options: { runoutIdleMaxS?: number } & Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): (RunoutAdvice & { swapAt: Date | null }) | null {
  const printer = input.printers.find((candidate) => candidate.id === printerId);
  if (printer === undefined) return null;
  const ready = readyOf(input, [], options);
  return adviceFor(
    input,
    printer,
    runout,
    ready,
    options.runoutIdleMaxS ?? printer.settings.runoutIdleMaxS ?? Number.POSITIVE_INFINITY,
  );
}

/** An order's verdict in the deadline forecast (scheduler spec 6.8, H16). */
export interface DeadlineVerdict {
  /** When the order's last part is expected to land; null when the replay never finishes it. */
  lastPartAt: Date | null;
  deadline: Date;
  /** It lands later than its deadline less the margin, or never. */
  misses: boolean;
}

const DAY_MS = 86_400_000;
/** The replay never looks further than this. */
const MAX_REPLAY_DAYS = 14;
/** A replay stops after this many decision runs, whatever the clock says. */
const MAX_REPLAY_RUNS = 2000;

/** The plate time an order still needs: each part's plates, rounded up, from the first plate that yields it. */
function workLeftS(input: SchedulerInput, order: SchedulerOrder): number {
  let total = 0;
  for (const [part, count] of Object.entries(countsOf(order))) {
    if (count <= 0) continue;
    const plate = input.plates.find((candidate) => (candidate.yields[part] ?? 0) > 0);
    if (plate === undefined) continue;
    total += Math.ceil(count / (plate.yields[part] ?? 1)) * printTimeS(plate);
  }
  return total;
}

/** Whether an order has no part left to print. */
function done(remaining: Record<string, number>): boolean {
  return Object.values(remaining).every((count) => count <= 0);
}

/**
 * Plays the queue forward with `decide` and no lookahead (H16): every ready printer chooses, its
 * plate runs to the visit that clears it, and the printer chooses again then. Busy printers join
 * once their print is cleared; unavailable and measuring ones sit out. Returns when each order's
 * last part lands, for the orders that finish before `horizon`.
 */
function replay(input: SchedulerInput, atRisk: Set<string>, horizon: number): Map<string, number> {
  const remaining = new Map(input.orders.map((order) => [order.id, countsOf(order)]));
  const lastPart = new Map<string, number>();
  const landed = new Map<string, number>();
  const tracked = input.orders.filter((order) => order.deadline !== null);
  /** When each printer is ready to choose again; null when not within the replay. */
  const freeAt = new Map<string, number | null>();
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind === 'ready' || (state.kind === 'reserved' && state.preheatSentAt === null)) {
      freeAt.set(printer.id, input.now.getTime());
    } else if (state.kind === 'busy' || state.kind === 'reserved') {
      const readyAt = new Date(state.endsAt.getTime() + printer.coolingS * 1000);
      const visits = visitsAt(input, printer.locationId, [
        { id: printer.id, readyAt, action: 'clear' },
      ]);
      const cleared = clearedAt(printer.id, visits);
      freeAt.set(printer.id, cleared === null ? null : cleared.doneAt.getTime());
    } else if (state.kind === 'measuring') {
      freeAt.set(printer.id, state.endsAt.getTime());
    } else {
      freeAt.set(printer.id, null);
    }
  }
  let now = input.now.getTime();
  for (let runs = 0; runs < MAX_REPLAY_RUNS; runs += 1) {
    if (tracked.every((order) => landed.has(order.id))) break;
    const ready = new Set(
      [...freeAt].flatMap(([id, at]) => (at !== null && at <= now ? [id] : [])),
    );
    if (ready.size > 0) {
      const decisions = decide(
        {
          ...input,
          now: new Date(now),
          orders: input.orders.map((order) => ({
            ...order,
            demand: order.demand.map((part) => ({
              ...part,
              count: remaining.get(order.id)?.[part.partId] ?? 0,
            })),
          })),
          printers: input.printers.map((printer) => {
            if (ready.has(printer.id)) return { ...printer, state: { kind: 'ready' } as const };
            const at = freeAt.get(printer.id) ?? null;
            return at === null
              ? { ...printer, state: { kind: 'unavailable', reason: 'offline' } as const }
              : {
                  ...printer,
                  state: {
                    kind: 'busy',
                    endsAt: new Date(at),
                    plateId: null,
                    parts: [],
                    paused: false,
                  } as const,
                };
          }),
          powerHolds: input.powerHolds.filter((hold) => hold.to.getTime() > now),
        },
        { lookahead: false, atRisk },
      );
      for (const decision of decisions) {
        if (decision.kind !== 'start') {
          // It may find work once others have chosen; it looks again at the next event.
          freeAt.set(decision.printerId, Number.NaN);
          continue;
        }
        const { chosen } = decision;
        const end = chosen.endsAt.getTime();
        // A plate brings every order it serves closer to done (scheduler spec 6.8, 9.5).
        for (const share of chosen.allocation) {
          const left = remaining.get(share.orderId);
          if (left === undefined) continue;
          for (const [part, count] of Object.entries(share.parts)) {
            if (part in left) left[part] = Math.max(0, (left[part] ?? 0) - count);
          }
          lastPart.set(share.orderId, Math.max(lastPart.get(share.orderId) ?? end, end));
          if (done(left) && !landed.has(share.orderId)) {
            landed.set(share.orderId, lastPart.get(share.orderId) as number);
          }
        }
        freeAt.set(decision.printerId, chosen.clearAt === null ? null : chosen.clearAt.getTime());
      }
    }
    const later = [...freeAt.values()].filter(
      (at): at is number => at !== null && !Number.isNaN(at) && at > now,
    );
    const next = later.length === 0 ? null : Math.min(...later);
    if (next === null || next > horizon) break;
    // Printers that found nothing try again at the next event.
    for (const [id, at] of freeAt) if (at !== null && Number.isNaN(at)) freeAt.set(id, next);
    now = next;
  }
  return landed;
}

/**
 * The deadline forecast (scheduler spec 6.8, H16). Orders done or past their deadline are left
 * out. It replays the queue until every order with a deadline is done or the horizon ends: the latest deadline plus a day, at most `maxDays` (14). Each
 * order's verdict comes from a replay with every other at-risk order boosted and its own boost
 * removed, so the flag does not flap. An order misses when its last part lands later than its
 * deadline less `deadlineMarginShare` of the work it still has, or never lands.
 */
export function forecastDeadlines(
  input: SchedulerInput,
  options: { atRisk?: Set<string>; maxDays?: number } = {},
): Map<string, DeadlineVerdict> {
  const atRisk = options.atRisk ?? new Set<string>();
  const result = new Map<string, DeadlineVerdict>();
  const orders = input.orders.filter(
    (order): order is SchedulerOrder & { deadline: Date } =>
      order.deadline !== null &&
      order.deadline.getTime() > input.now.getTime() &&
      !done(countsOf(order)),
  );
  if (orders.length === 0) return result;
  const now = input.now.getTime();
  const latest = Math.max(...orders.map((order) => order.deadline.getTime()));
  const horizon = Math.min(latest + DAY_MS, now + (options.maxDays ?? MAX_REPLAY_DAYS) * DAY_MS);
  const replays = new Map<string, Map<string, number>>();
  for (const order of orders) {
    const others = new Set([...atRisk].filter((id) => id !== order.id));
    const key = [...others].sort().join(',');
    let landed = replays.get(key);
    if (landed === undefined) {
      landed = replay(input, others, horizon);
      replays.set(key, landed);
    }
    const at = landed.get(order.id);
    const marginMs = workLeftS(input, order) * input.deadlineMarginShare * 1000;
    result.set(order.id, {
      lastPartAt: at === undefined ? null : new Date(at),
      deadline: order.deadline,
      misses: at === undefined || at > order.deadline.getTime() - marginMs,
    });
  }
  return result;
}

/**
 * The orders at risk after a forecast (H16): those whose replay without their own boost misses.
 * A flag clears only when that replay makes it with the margin, and an order that is done or past
 * its deadline, no longer in the forecast, drops out.
 */
export function nextAtRisk(
  _previous: Set<string>,
  forecast: Map<string, DeadlineVerdict>,
): Set<string> {
  return new Set([...forecast].flatMap(([id, verdict]) => (verdict.misses ? [id] : [])));
}
