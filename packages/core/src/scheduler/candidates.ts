import type {
  SchedulerInput,
  SchedulerOrder,
  SchedulerPlate,
  SchedulerPrinter,
  SchedulerQueue,
  WaitReason,
} from './model.ts';

/** Remaining parts per order id, consumed as a run hands out plates. */
export type Demand = Map<string, Record<string, number>>;

/** A plate a printer could print for an order, before the engine times and ranks it. */
export interface Candidate {
  plate: SchedulerPlate;
  order: SchedulerOrder;
  queue: SchedulerQueue;
  deadlineAtRisk: boolean;
}

type CandidateInput = Pick<SchedulerInput, 'orders' | 'queues' | 'plates'>;

/** The demand of the orders, copied so a run can consume it without touching the input. */
export function demandOf(orders: SchedulerOrder[]): Demand {
  return new Map(orders.map((order) => [order.id, { ...order.remaining }]));
}

/** A name as people type it: case and the spaces around it do not count ("ff8800" is "FF8800 "). */
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function filamentMatches(printer: SchedulerPrinter, plate: SchedulerPlate): boolean {
  return (
    printer.spool !== null &&
    same(printer.spool.material, plate.material) &&
    same(printer.spool.colour, plate.colour)
  );
}

/** The plate's profile is the printer's (I21), the printer has its tags, and the spool matches. */
export function fits(printer: SchedulerPrinter, plate: SchedulerPlate): boolean {
  return (
    printer.profileId !== null &&
    printer.profileId === plate.profileId &&
    plate.requiredTags.every((tag) => printer.tags.includes(tag)) &&
    filamentMatches(printer, plate)
  );
}

export function needs(remaining: Record<string, number>, plate: SchedulerPlate): boolean {
  return Object.keys(plate.yields).some((part) => (remaining[part] ?? 0) > 0);
}

/** Parts the plate yields beyond what the order still needs (spec 4.3.6). */
export function surplus(remaining: Record<string, number>, plate: SchedulerPlate): number {
  return Object.entries(plate.yields).reduce(
    (sum, [part, count]) => sum + Math.max(0, count - (remaining[part] ?? 0)),
    0,
  );
}

/** The demand after the order gets the plate; a new map, and no part goes below zero. */
export function consume(demand: Demand, orderId: string, plate: SchedulerPlate): Demand {
  const next: Demand = new Map(demand);
  const remaining = { ...(demand.get(orderId) ?? {}) };
  for (const [part, count] of Object.entries(plate.yields)) {
    if (part in remaining) remaining[part] = Math.max(0, (remaining[part] ?? 0) - count);
  }
  next.set(orderId, remaining);
  return next;
}

/**
 * The plates a printer may print: for each order of a queue it serves, the plates that still have
 * demand, fit the printer and pass the mask of allowed pairs.
 */
export function candidatesFor(
  printer: SchedulerPrinter,
  input: CandidateInput,
  demand: Demand,
  options: {
    allowed?: (printerId: string, plateId: string) => boolean;
    atRisk?: Set<string>;
  } = {},
): Candidate[] {
  const result: Candidate[] = [];
  for (const order of input.orders) {
    if (!printer.queueIds.includes(order.queueId)) continue;
    const queue = input.queues.find((q) => q.id === order.queueId);
    if (queue === undefined) continue;
    const remaining = demand.get(order.id) ?? {};
    for (const plate of input.plates) {
      if (!needs(remaining, plate) || !fits(printer, plate)) continue;
      if (options.allowed !== undefined && !options.allowed(printer.id, plate.id)) continue;
      result.push({
        plate,
        order,
        queue,
        deadlineAtRisk: options.atRisk?.has(order.id) ?? false,
      });
    }
  }
  return result;
}

/**
 * Why a printer has no candidate, checked in this order: it serves no existing queue, it has no
 * spool, no order of its queues has parts left, else no plate fits it.
 */
export function waitReasonFor(
  printer: SchedulerPrinter,
  input: CandidateInput,
  demand: Demand,
): WaitReason {
  const queueIds = printer.queueIds.filter((id) => input.queues.some((q) => q.id === id));
  if (queueIds.length === 0) return 'no_queue';
  if (printer.spool === null) return 'no_filament';
  const hasDemand = input.orders.some(
    (order) =>
      queueIds.includes(order.queueId) &&
      Object.values(demand.get(order.id) ?? {}).some((count) => count > 0),
  );
  if (!hasDemand) return 'no_demand';
  return 'no_matching_plate';
}
