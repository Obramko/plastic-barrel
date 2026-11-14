import { materialAccepted } from '../production/colour-rules.ts';
import type {
  Allocation,
  ConfirmationReason,
  RoleRule,
  SchedulerInput,
  SchedulerOrder,
  SchedulerPlate,
  SchedulerPrinter,
  SchedulerQueue,
  SpareSpool,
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
  /** Why a person must confirm the start; empty when the engine can verify the filament (R24). */
  confirmationReasons: ConfirmationReason[];
}

type CandidateInput = Pick<SchedulerInput, 'orders' | 'queues' | 'plates'> &
  Partial<Pick<SchedulerInput, 'spareSpools' | 'allowed'>>;

/** Each printer's allowed plates as a set, made once per list of the input. */
const allowedSets = new WeakMap<readonly string[], Set<string>>();

/** The plates the input allows a printer, or null when it allows every plate. */
function allowedOf(input: CandidateInput, printerId: string): Set<string> | null {
  const ids =
    input.allowed === undefined
      ? undefined
      : Object.hasOwn(input.allowed, printerId)
        ? input.allowed[printerId]
        : undefined;
  if (ids === undefined) return null;
  let set = allowedSets.get(ids);
  if (set === undefined) {
    set = new Set(ids);
    allowedSets.set(ids, set);
  }
  return set;
}

/** The counts of an order's demand by part id. */
export function countsOf(order: SchedulerOrder): Record<string, number> {
  return Object.fromEntries(order.demand.map((part) => [part.partId, part.count]));
}

/**
 * Parts a standing need still asks for (scheduler spec 17.2): its stock target in kits times the
 * parts one kit takes, less the stock and what runs, never below zero.
 */
export function standingCount(part: {
  targetKits: number;
  perKit: number;
  stock: number;
  running: number;
}): number {
  return Math.max(0, part.targetKits * part.perKit - part.stock - part.running);
}

/** The demand of the orders, copied so a run can consume it without touching the input. */
export function demandOf(orders: SchedulerOrder[]): Demand {
  return new Map(orders.map((order) => [order.id, countsOf(order)]));
}

/** The plate's profile is the printer's (I21) and the printer has its tags. */
export function fits(printer: SchedulerPrinter, plate: SchedulerPlate): boolean {
  return (
    printer.profileId !== null &&
    printer.profileId === plate.profileId &&
    plate.requiredTags.every((tag) => printer.tags.includes(tag))
  );
}

/** Whether the loaded spool may print a part for an order (M2a spec section 7, plan R4, R24). */
export type ColourFit = 'fits' | 'needs_person' | 'no';

const ANY_RULE: Omit<RoleRule, 'roleId'> = { materials: null, accepts: null, mixing: true };

/**
 * Whether the printer's spool suits every colour of `partId` as `order` wants it on this plate:
 * first the materials of the slot and the spool (`no`), then the filament. A manual filament (no
 * filament id) suits only colours that accept any filament on a slot without links, and then only
 * with a person. A slot without links or a plate with a change at a pause needs a person (R24).
 * The spool loaded prints the first slot of such a plate; the others are loaded at the pause, so
 * only their material is judged now. Without mixing, a colour-bound part whose spool cannot finish the plate needs a spare of the same group
 * that the slot is linked to; with mixing, any group of the rule (R4).
 */
export function partFit(
  printer: SchedulerPrinter,
  plate: SchedulerPlate,
  order: SchedulerOrder,
  partId: string,
  spares: SpareSpool[],
): ColourFit {
  const spool = printer.spool;
  if (spool === null) return 'no';
  const rules = order.demand.find((part) => part.partId === partId)?.roles ?? [];
  const entries = plate.roles
    .filter((entry) => entry.partId === partId)
    .map((entry) => ({
      slot: plate.slots.find((slot) => slot.slot === entry.slot),
      rule: rules.find((rule) => rule.roleId === entry.roleId) ?? {
        roleId: entry.roleId,
        ...ANY_RULE,
      },
    }));
  if (entries.some((entry) => entry.slot === undefined)) return 'no';
  const bound = entries as Array<{
    slot: NonNullable<(typeof entries)[number]['slot']>;
    rule: RoleRule;
  }>;
  const atPause = hasPauseChange(plate);
  const first = plate.slots[0]?.slot;
  const loaded = atPause ? bound.filter(({ slot }) => slot.slot === first) : bound;
  const materialsFit =
    bound.every(({ slot, rule }) => materialAccepted(rule.materials, slot.material)) &&
    loaded.every(({ rule }) => materialAccepted(rule.materials, spool.material));
  if (!materialsFit) return 'no';
  const filamentId = spool.filamentId;
  if (filamentId === null) {
    const unknownAllowed = loaded.every(
      ({ slot, rule }) => rule.accepts === null && slot.compatibleFilamentIds === null,
    );
    return unknownAllowed ? 'needs_person' : 'no';
  }
  const inGroup = (rule: RoleRule, id: string) =>
    rule.accepts === null || rule.accepts.some((group) => group.includes(id));
  if (!loaded.every(({ rule }) => inGroup(rule, filamentId))) return 'no';
  if (loaded.some(({ slot }) => slot.compatibleFilamentIds === null)) return 'needs_person';
  if (!loaded.every(({ slot }) => slot.compatibleFilamentIds?.includes(filamentId) === true)) {
    return 'no';
  }
  if (atPause) return 'needs_person';
  const colourBound = bound.some(({ rule }) => rule.accepts !== null);
  const short = spool.remainingG !== null && spool.remainingG < plate.filamentG;
  if (!colourBound || !short) return 'fits';
  const spareFits = (spare: SpareSpool) =>
    bound.every(
      ({ slot, rule }) =>
        slot.compatibleFilamentIds?.includes(spare.filamentId) === true &&
        materialAccepted(rule.materials, spare.material) &&
        (rule.accepts === null ||
          (rule.mixing
            ? inGroup(rule, spare.filamentId)
            : rule.accepts.some((g) => g.includes(filamentId) && g.includes(spare.filamentId)))),
    );
  return spares.some(spareFits) ? 'fits' : 'no';
}

/** The fit of a whole plate for an order: the worst over the parts it demands and the plate yields. */
export function colourFit(
  printer: SchedulerPrinter,
  plate: SchedulerPlate,
  order: SchedulerOrder,
  spares: SpareSpool[],
): ColourFit {
  const parts = order.demand.filter(
    (part) => part.count > 0 && (plate.yields[part.partId] ?? 0) > 0,
  );
  const fitsOf = parts.map((part) => partFit(printer, plate, order, part.partId, spares));
  if (fitsOf.includes('no')) return 'no';
  return fitsOf.includes('needs_person') ? 'needs_person' : 'fits';
}

/** Why a plate needs a person when its fit is `needs_person` (R24). */
function reasonsFor(plate: SchedulerPlate): ConfirmationReason[] {
  if (!hasPauseChange(plate)) return ['filament_unmapped'];
  const unlinked = plate.slots[0]?.compatibleFilamentIds === null;
  return unlinked ? ['pause_change', 'filament_unmapped'] : ['pause_change'];
}

/**
 * Whether the scheduler leaves a plate to a person (M2b spec 6.2, 11.1 item 6): one printer has one
 * spool to plan with, so several tools or a multi-material unit start by hand only.
 */
export function startsByHandOnly(plate: Pick<SchedulerPlate, 'slots'>): boolean {
  const tools = plate.slots.filter((slot) => slot.feed === 'tool').length;
  return tools > 1 || plate.slots.some((slot) => slot.feed === 'unit');
}

/** Whether a plate stops for a filament change at a pause. */
function hasPauseChange(plate: Pick<SchedulerPlate, 'slots'>): boolean {
  return plate.slots.some((slot) => slot.feed === 'pause');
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
  input: Pick<SchedulerInput, 'orders' | 'queues'> & Partial<Pick<SchedulerInput, 'spareSpools'>>,
  demand: Demand,
  atRisk: Set<string>,
): Allocation {
  const spares = input.spareSpools ?? [];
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
      // A part goes to an order only when the loaded spool suits that order's colours (M2a §7).
      if (partFit(printer, plate, order, part, spares) === 'no') continue;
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
 * The plates a printer may print, each once: those that fit the printer, that the input allows it
 * (`input.allowed`), that pass the mask of allowed pairs and give a part to an order of its queues (scheduler spec 9.5). Orders outside its queues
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
  const allowed = allowedOf(input, printer.id);
  const result: Candidate[] = [];
  for (const plate of input.plates) {
    if (!fits(printer, plate) || startsByHandOnly(plate)) continue;
    if (allowed !== null && !allowed.has(plate.id)) continue;
    if (options.allowed !== undefined && !options.allowed(printer.id, plate.id)) continue;
    const allocation = allocate(printer, plate, input, demand, atRisk);
    const order = input.orders.find((o) => o.id === allocation[0]?.orderId);
    if (order === undefined || !served.includes(order.queueId)) continue;
    const queue = input.queues.find((q) => q.id === order.queueId) as SchedulerQueue;
    const given = (part: string) => allocation.some((share) => (share.parts[part] ?? 0) > 0);
    const spares = input.spareSpools ?? [];
    const needsPerson = allocation.some((share) => {
      const owner = input.orders.find((o) => o.id === share.orderId);
      return (
        owner !== undefined &&
        Object.keys(share.parts).some(
          (part) => partFit(printer, plate, owner, part, spares) === 'needs_person',
        )
      );
    });
    result.push({
      plate,
      order,
      queue,
      allocation,
      deadlineAtRisk: atRisk.has(order.id),
      onlyAtRisk:
        allocation.every((share) => atRisk.has(share.orderId)) &&
        Object.entries(plate.yields).every(([part, count]) => count <= 0 || given(part)),
      confirmationReasons: needsPerson ? reasonsFor(plate) : [],
    });
  }
  return result;
}

/**
 * The versions of the plates queued for these printers now: the candidates each could print against
 * the whole demand. Keeping space free on a printer leaves their files (M2b spec 3.4).
 */
export function queuedVersions(input: SchedulerInput, printerIds: readonly string[]): Set<string> {
  const demand = demandOf(input.orders);
  const versions = new Set<string>();
  for (const printer of input.printers) {
    if (!printerIds.includes(printer.id)) continue;
    for (const candidate of candidatesFor(printer, input, demand)) {
      versions.add(candidate.plate.versionId);
    }
  }
  return versions;
}

/**
 * Why a printer has no candidate, checked in this order: it serves no existing queue, it has no
 * spool, no order of its queues has parts left, the plates that would serve start by hand only, a
 * plate passes profile, tags and demand but no loaded filament matches the orders' colours, else no
 * plate fits it.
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
  const spares = input.spareSpools ?? [];
  const wanting = input.orders.filter((order) => queueIds.includes(order.queueId));
  const wanted = (plate: SchedulerPlate) =>
    wanting.flatMap((order) =>
      Object.entries(demand.get(order.id) ?? {})
        .filter(([part, count]) => count > 0 && (plate.yields[part] ?? 0) > 0)
        .map(([part]) => ({ order, part })),
    );
  const near = input.plates.filter((plate) => fits(printer, plate) && wanted(plate).length > 0);
  if (near.length > 0 && near.every(startsByHandOnly)) return 'starts_by_hand_only';
  const blockedByColour =
    near.length > 0 &&
    near.every((plate) =>
      wanted(plate).every(
        ({ order, part }) => partFit(printer, plate, order, part, spares) === 'no',
      ),
    );
  return blockedByColour ? 'no_matching_colour' : 'no_matching_plate';
}
