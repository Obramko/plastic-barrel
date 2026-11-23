import { printTimeS } from '../production/print-time.ts';
import { visitsAt } from '../visits/forecast.ts';
import { clearedAt } from '../visits/visits.ts';
import { countsOf } from './candidates.ts';
import { decide } from './decide.ts';
import type { SchedulerInput, SchedulerOrder } from './model.ts';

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
