import type {
  Allocation,
  SchedulerInput,
  SchedulerOrder,
  SchedulerPlate,
  SchedulerPrinter,
  SchedulerQueue,
  WaitReason,
} from './model.ts';

/** Remaining parts per order id, consumed as a run hands out plates. */
export type Demand = Map<string, Record<string, number>>;

/** A plate a printer could print, with the orders it serves, before the engine times and ranks it. */
export interface Candidate {
  plate: SchedulerPlate;
  /** The lead order: the first in the allocation, always from the printer's queues. */
  order: SchedulerOrder;
  queue: SchedulerQueue;
  allocation: Allocation;
  /** The lead order's forecast misses its deadline. */
  deadlineAtRisk: boolean;
  /** Every part type goes to orders at risk and to no other order (scheduler spec 9.7). */
  onlyAtRisk: boolean;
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

/** The queues a printer serves that exist in the input. */
function servedQueueIds(
  printer: SchedulerPrinter,
  input: Pick<SchedulerInput, 'queues'>,
): string[] {
  return printer.queueIds.filter((id) => input.queues.some((q) => q.id === id));
}

/**
 * Hands out the plate's parts count by count (scheduler spec 9.5): to the orders of the printer's
 * queues first, then to every other order; within each group orders at risk first, then queue
 * priority, order priority and age. Each order takes at most its remaining demand of a part; what
 * no order takes is surplus.
 */
export function allocate(
  printer: SchedulerPrinter,
  plate: SchedulerPlate,
  input: Pick<SchedulerInput, 'orders' | 'queues'>,
  demand: Demand,
  atRisk: Set<string>,
): Allocation {
  const served = servedQueueIds(printer, input);
  const queuePriority = (order: SchedulerOrder) =>
    input.queues.find((q) => q.id === order.queueId)?.priority ?? Number.POSITIVE_INFINITY;
  // `input.orders` comes oldest first and the sort is stable, so age breaks the last tie.
  const ordered = [...input.orders].sort(
    (a, b) =>
      Number(served.includes(b.queueId)) - Number(served.includes(a.queueId)) ||
      Number(atRisk.has(b.id)) - Number(atRisk.has(a.id)) ||
      queuePriority(a) - queuePriority(b) ||
      a.priority - b.priority,
  );
  const left = { ...plate.yields };
  const allocation: Allocation = [];
  for (const order of ordered) {
    const remaining = demand.get(order.id) ?? {};
    const parts: Record<string, number> = {};
    for (const part of Object.keys(plate.yields)) {
      const count = Math.min(left[part] ?? 0, remaining[part] ?? 0);
      if (count <= 0) continue;
      parts[part] = count;
      left[part] = (left[part] ?? 0) - count;
    }
    if (Object.keys(parts).length > 0) allocation.push({ orderId: order.id, parts });
  }
  return allocation;
}

/** Parts the plate yields that its allocation gives to no order (scheduler spec 9.2). */
export function surplus(plate: SchedulerPlate, allocation: Allocation): number {
  return Object.entries(plate.yields).reduce((sum, [part, count]) => {
    const given = allocation.reduce((total, share) => total + (share.parts[part] ?? 0), 0);
    return sum + Math.max(0, count - given);
  }, 0);
}

/** The demand after every order gets its share; a new map, and no part goes below zero. */
export function consume(demand: Demand, allocation: Allocation): Demand {
  const next: Demand = new Map(demand);
  for (const share of allocation) {
    const remaining = { ...(next.get(share.orderId) ?? {}) };
    for (const [part, count] of Object.entries(share.parts)) {
      if (part in remaining) remaining[part] = Math.max(0, (remaining[part] ?? 0) - count);
    }
    next.set(share.orderId, remaining);
  }
  return next;
}

/**
 * The plates a printer may print, each once: those that fit the printer, pass the mask of allowed
 * pairs and give a part to an order of its queues (scheduler spec 9.5). Orders outside its queues
 * take parts but never make a plate a candidate.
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
  const atRisk = options.atRisk ?? new Set<string>();
  const served = servedQueueIds(printer, input);
  const result: Candidate[] = [];
  for (const plate of input.plates) {
    if (!fits(printer, plate)) continue;
    if (options.allowed !== undefined && !options.allowed(printer.id, plate.id)) continue;
    const allocation = allocate(printer, plate, input, demand, atRisk);
    const order = input.orders.find((o) => o.id === allocation[0]?.orderId);
    if (order === undefined || !served.includes(order.queueId)) continue;
    const queue = input.queues.find((q) => q.id === order.queueId) as SchedulerQueue;
    const given = (part: string) => allocation.some((share) => (share.parts[part] ?? 0) > 0);
    result.push({
      plate,
      order,
      queue,
      allocation,
      deadlineAtRisk: atRisk.has(order.id),
      onlyAtRisk:
        allocation.every((share) => atRisk.has(share.orderId)) &&
        Object.entries(plate.yields).every(([part, count]) => count <= 0 || given(part)),
    });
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
  const queueIds = servedQueueIds(printer, input);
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
