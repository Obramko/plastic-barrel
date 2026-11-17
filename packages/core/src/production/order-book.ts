import { type ColourWorld, type LotFilament, lotMatches } from './colour-rules.ts';
import { marginFor, requiredFor } from './margins.ts';
import {
  type Batch,
  type BatchState,
  type BomLine,
  type Order,
  type OrderPart,
  type OrderState,
  orderQuantity,
} from './model.ts';

/** Why a lot's count changed (M2a spec 2.8). */
export type MovementReason =
  | 'printed'
  | 'reserved'
  | 'released'
  | 'boxed'
  | 'corrected'
  | 'cancelled'
  | 'untracked';

/**
 * What tells one lot from another (spec 2.8): the part, the filament of each role and the holder.
 * There is one lot per key; parts arriving with the same key add to it.
 */
export interface LotKey {
  partId: string;
  /** Null for free stock. */
  batchId: string | null;
  /** The filament of each role of the part, by role id; a missing role is unknown. */
  filaments: Record<string, LotFilament>;
}

/** A lot as the order book sees it: its key and how many parts it holds. */
export interface BookLot extends LotKey {
  count: number;
}

/**
 * The filaments of a lot in the one form lots are compared in: roles by id, no `unknown` entries
 * (a missing role is unknown), mixed filament ids sorted and without repeats.
 */
export function lotFilaments(filaments: Record<string, LotFilament>): Record<string, LotFilament> {
  const entries: Array<[string, LotFilament]> = [];
  for (const roleId of Object.keys(filaments).sort()) {
    const entry = filaments[roleId];
    if (entry === undefined || entry.kind === 'unknown') continue;
    entries.push([
      roleId,
      entry.kind === 'filaments'
        ? { kind: 'filaments', filamentIds: [...new Set(entry.filamentIds)].sort() }
        : entry,
    ]);
  }
  return Object.fromEntries(entries);
}

/** Whether two keys name the same lot. */
export function sameLot(a: LotKey, b: LotKey): boolean {
  return (
    a.partId === b.partId &&
    a.batchId === b.batchId &&
    JSON.stringify(lotFilaments(a.filaments)) === JSON.stringify(lotFilaments(b.filaments))
  );
}

function keyOf(lot: LotKey, batchId: string | null = lot.batchId): LotKey {
  return { partId: lot.partId, batchId, filaments: lotFilaments(lot.filaments) };
}

/** One snapshot of the order book that the rules of spec section 3 read (plan R8). */
export interface OrderBook {
  orders: Order[];
  batches: Batch[];
  lots: BookLot[];
  /** The priority of each queue by id, 1 the highest. */
  queuePriority: Record<string, number>;
  /** The BOM lines of each product an order names, by product id. */
  bom: Record<string, BomLine[]>;
  /** The colour world of an order: its own `colourMatchDeltaE`, the filament maps. */
  world: (orderId: string) => ColourWorld;
  namedOf: (filamentId: string) => string | null;
  /** The farm setting `stockFeature` (plan R33). */
  stock: 'on' | 'off';
  /** The highest batch number each order has opened, deleted batches included, by order id. */
  lastBatchNumber: Record<string, number>;
}

/** Parts that running prints will deliver, per batch and part (plan R14). */
export interface RunningWork {
  /**
   * `within` is the store's transaction, when the caller has one: a count read in it sees what the
   * transaction changed, such as a run it settled (M2c R7).
   */
  forBatches(batchIds: string[], within?: unknown): Promise<Map<string, Record<string, number>>>;
}

/** Until M2b has print runs, nothing runs (plan R14). */
export const NO_RUNNING_WORK: RunningWork = {
  forBatches: async () => new Map(),
};

/**
 * A change the rules decide and the store applies, in order. Ids of new batches are placeholders
 * that start with `pending:`; the store gives them real ids as it applies them. Lots are named by
 * key; the store makes a lot the first time parts move into its key.
 */
export type BookChange =
  | {
      kind: 'move';
      /** The lot parts leave; null when they arrive from outside (printed, corrected). */
      from: LotKey | null;
      /** The lot they go to; null when they leave the system (boxed, untracked). */
      to: LotKey | null;
      count: number;
      reason: MovementReason;
      /** The batch the movement is about, for the history. */
      batchId: string | null;
      /**
       * For a count made by hand: how many there were before it and how many the person counted, of
       * the whole part (`part`, F192) or of the lot the parts move in or out of (`lot`, F198).
       */
      counted?: { from: number; to: number; scope: 'part' | 'lot' };
    }
  | { kind: 'batch_state'; batchId: string; state: BatchState; at: Date }
  | { kind: 'open_batch'; batch: Batch; at: Date }
  | { kind: 'resize_batch'; batchId: string; quantity: number; parts: Batch['parts'] }
  | { kind: 'delete_batch'; batchId: string }
  | { kind: 'order_state'; orderId: string; state: OrderState }
  | {
      kind: 'update_order';
      orderId: string;
      quantity?: number;
      batchSize?: number;
      parts?: OrderPart[];
    };

/** A change the order book refuses. */
export class BookRuleError extends Error {
  readonly code:
    | 'below_closed'
    | 'stock_off'
    | 'not_found'
    | 'batch_not_found'
    | 'closed'
    | 'not_active'
    | 'below_zero'
    | 'duplicate_colour'
    | 'archived'
    | 'invalid_rule';

  constructor(code: BookRuleError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

let pending = 0;
function pendingId(kind: 'batch'): string {
  pending += 1;
  return `pending:${kind}:${pending}`;
}

/** Adds `count` parts to the lot of `key`, making it when missing; like the store's book, no lot at 0. */
function addTo(lots: BookLot[], key: LotKey, count: number): BookLot[] {
  const next = lots.some((lot) => sameLot(lot, key))
    ? lots.map((lot) => (sameLot(lot, key) ? { ...lot, count: lot.count + count } : lot))
    : [...lots, { ...keyOf(key), count }];
  return next.filter((lot) => lot.count !== 0);
}

/** Applies changes to a copy of the book, as the store will apply them. */
export function applyChanges(book: OrderBook, changes: BookChange[]): OrderBook {
  let { orders, batches, lots, lastBatchNumber } = book;
  for (const change of changes) {
    switch (change.kind) {
      case 'move':
        if (change.from !== null) lots = addTo(lots, change.from, -change.count);
        if (change.to !== null) lots = addTo(lots, change.to, change.count);
        break;
      case 'batch_state':
        batches = batches.map((b) => (b.id === change.batchId ? { ...b, state: change.state } : b));
        break;
      case 'open_batch':
        batches = [...batches, change.batch];
        lastBatchNumber = {
          ...lastBatchNumber,
          [change.batch.orderId]: Math.max(
            lastBatchNumber[change.batch.orderId] ?? 0,
            change.batch.number,
          ),
        };
        break;
      case 'resize_batch':
        batches = batches.map((b) =>
          b.id === change.batchId ? { ...b, quantity: change.quantity, parts: change.parts } : b,
        );
        break;
      case 'delete_batch': {
        // What the batch still held joins the free lots, as the store folds it.
        const held = lots.filter((lot) => lot.batchId === change.batchId);
        batches = batches.filter((b) => b.id !== change.batchId);
        lots = lots.filter((lot) => lot.batchId !== change.batchId);
        for (const lot of held) lots = addTo(lots, keyOf(lot, null), lot.count);
        break;
      }
      case 'order_state':
        orders = orders.map((o) => (o.id === change.orderId ? { ...o, state: change.state } : o));
        break;
      case 'update_order':
        orders = orders.map((o) => {
          if (o.id !== change.orderId) return o;
          const target =
            change.quantity === undefined
              ? o.target
              : o.target.kind === 'product'
                ? { ...o.target, kits: change.quantity }
                : { ...o.target, count: change.quantity };
          return {
            ...o,
            target,
            batchSize: change.batchSize ?? o.batchSize,
            parts: change.parts ?? o.parts,
          };
        });
        break;
    }
  }
  return { ...book, orders, batches, lots, lastBatchNumber };
}

/** The parts of a batch's part in lots it holds. */
export function have(book: OrderBook, batchId: string, partId: string): number {
  return book.lots
    .filter((lot) => lot.batchId === batchId && lot.partId === partId)
    .reduce((sum, lot) => sum + lot.count, 0);
}

function orderOf(book: OrderBook, orderId: string): Order | undefined {
  return book.orders.find((order) => order.id === orderId);
}

/** remaining(B, P) = max(0, need − have − running) for an open batch, else 0 (spec 3.1). */
export function remaining(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  batchId: string,
  partId: string,
): number {
  const batch = book.batches.find((b) => b.id === batchId);
  const part = batch?.parts.find((p) => p.partId === partId);
  if (batch === undefined || batch.state !== 'open' || part === undefined) return 0;
  const runs = running.get(batchId)?.[partId] ?? 0;
  return Math.max(0, part.required + part.margin - have(book, batchId, partId) - runs);
}

/** What a batch of `quantity` kits or parts needs of each part of the order (spec 2.2, 2.7). */
export function batchParts(book: OrderBook, order: Order, quantity: number): Batch['parts'] {
  const override = (partId: string) => order.parts.find((part) => part.partId === partId)?.margin;
  if (order.target.kind === 'part') {
    const margin = override(order.target.partId) ?? null;
    return [
      {
        partId: order.target.partId,
        required: requiredFor(quantity, 1),
        margin: marginFor(margin, quantity, 1),
      },
    ];
  }
  return (book.bom[order.target.productId] ?? []).map((line) => {
    const margin = override(line.partId) ?? line.margin;
    return {
      partId: line.partId,
      required: requiredFor(quantity, line.quantity),
      margin: marginFor(margin, quantity, line.quantity),
    };
  });
}

/** Whether a lot of `partId` with these filaments suits the order's rules for every role. */
function accepts(
  book: OrderBook,
  order: Order,
  partId: string,
  filaments: Record<string, LotFilament>,
  roleIds: string[],
  undecided: readonly string[] = [],
): boolean {
  const rules = order.parts.find((part) => part.partId === partId)?.rules ?? [];
  const roles = new Set([...roleIds, ...Object.keys(filaments), ...rules.map((r) => r.roleId)]);
  for (const roleId of undecided) roles.delete(roleId);
  const world = book.world(order.id);
  return [...roles].every((roleId) =>
    lotMatches(
      rules.find((rule) => rule.roleId === roleId) ?? null,
      filaments[roleId] ?? { kind: 'unknown' },
      world,
      book.namedOf,
    ),
  );
}

/** Whether an order's rules take a part printed with these filaments, role by role. */
export function orderAccepts(
  book: OrderBook,
  orderId: string,
  partId: string,
  filaments: Record<string, LotFilament>,
  /** Colours whose filament is not chosen yet, as those loaded at a pause: no rule judges them. */
  undecided: readonly string[] = [],
): boolean {
  const order = orderOf(book, orderId);
  return (
    order !== undefined &&
    accepts(book, order, partId, filaments, Object.keys(filaments), undecided)
  );
}

/** The free-stock order of spec 3.3: queue priority, order priority, the older order, batch number. */
function claimOrder(book: OrderBook): (a: Batch, b: Batch) => number {
  return (a, b) => {
    const oa = orderOf(book, a.orderId);
    const ob = orderOf(book, b.orderId);
    if (oa === undefined || ob === undefined) return 0;
    return (
      (book.queuePriority[oa.queueId] ?? 1) - (book.queuePriority[ob.queueId] ?? 1) ||
      oa.priority - ob.priority ||
      oa.createdAt.getTime() - ob.createdAt.getTime() ||
      a.number - b.number
    );
  };
}

/** Active orders in the free-stock order of spec 3.3: queue priority, priority, the older first. */
export function ordersByClaim(book: OrderBook): Order[] {
  return [...book.orders]
    .filter((order) => order.state === 'active')
    .sort(
      (a, b) =>
        (book.queuePriority[a.queueId] ?? 1) - (book.queuePriority[b.queueId] ?? 1) ||
        a.priority - b.priority ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
}

/** Moves `count` parts of `lot` to the lot of the same filaments held by `batchId` (or free). */
function moveLot(
  lot: BookLot,
  batchId: string | null,
  count: number,
  reason: MovementReason,
  movementBatch: string | null,
): BookChange[] {
  return [
    {
      kind: 'move',
      from: keyOf(lot),
      to: keyOf(lot, batchId),
      count,
      reason,
      batchId: movementBatch,
    },
  ];
}

/** Smallest lots first, so leftovers go before large piles (spec 3.3); ties by filaments, for a stable order. */
function smallestFirst(a: BookLot, b: BookLot): number {
  const byCount = a.count - b.count;
  if (byCount !== 0) return byCount;
  const fa = JSON.stringify(lotFilaments(a.filaments));
  const fb = JSON.stringify(lotFilaments(b.filaments));
  return fa < fb ? -1 : fa > fb ? 1 : 0;
}

/** One round of settling; the changes of the first rule that has any. */
function settleRound(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  now: Date,
): BookChange[] {
  const roleIdsOf = (partId: string) =>
    Object.keys(book.lots.find((lot) => lot.partId === partId)?.filaments ?? {});
  // Complete and reopen (spec 2.7).
  for (const batch of book.batches) {
    const order = orderOf(book, batch.orderId);
    if (order === undefined || order.state === 'cancelled' || batch.state === 'closed') continue;
    const full = batch.parts.every((part) => have(book, batch.id, part.partId) >= part.required);
    if (batch.state === 'open' && full) {
      return [{ kind: 'batch_state', batchId: batch.id, state: 'complete', at: now }];
    }
    if (batch.state === 'complete' && !full) {
      return [{ kind: 'batch_state', batchId: batch.id, state: 'open', at: now }];
    }
  }
  // Open the next batch (spec 3.2); a paused order opens none (R9).
  for (const order of book.orders) {
    if (order.state !== 'active') continue;
    const own = book.batches
      .filter((b) => b.orderId === order.id)
      .sort((a, b) => a.number - b.number);
    const batched = own.reduce((sum, b) => sum + b.quantity, 0);
    const left = orderQuantity(order) - batched;
    if (left <= 0) continue;
    const newest = own.at(-1);
    const covered =
      newest === undefined ||
      newest.parts.every((part) => remaining(book, running, newest.id, part.partId) === 0);
    if (!covered) continue;
    const quantity = Math.min(order.batchSize, left);
    return [
      {
        kind: 'open_batch',
        at: now,
        batch: {
          id: pendingId('batch'),
          orderId: order.id,
          // A deleted batch's number is never given again (spec 2.7).
          number: Math.max(book.lastBatchNumber[order.id] ?? 0, newest?.number ?? 0) + 1,
          quantity,
          state: 'open',
          parts: batchParts(book, order, quantity),
        },
      },
    ];
  }
  // Take free stock (spec 3.3, R11): need minus have, running not subtracted.
  if (book.stock === 'on') {
    const wanting = book.batches
      .filter((b) => b.state === 'open' && orderOf(book, b.orderId)?.state === 'active')
      .sort(claimOrder(book));
    for (const batch of wanting) {
      const order = orderOf(book, batch.orderId);
      if (order === undefined) continue;
      for (const part of batch.parts) {
        const want = part.required + part.margin - have(book, batch.id, part.partId);
        if (want <= 0) continue;
        const lot = book.lots
          .filter(
            (l) =>
              l.batchId === null &&
              l.partId === part.partId &&
              l.count > 0 &&
              accepts(book, order, part.partId, l.filaments, roleIdsOf(part.partId)),
          )
          .sort(smallestFirst)[0];
        if (lot === undefined) continue;
        return moveLot(lot, batch.id, Math.min(want, lot.count), 'reserved', batch.id);
      }
    }
  }
  // An order is done when every batch is closed and nothing is left to batch.
  for (const order of book.orders) {
    if (order.state !== 'active' && order.state !== 'paused') continue;
    const own = book.batches.filter((b) => b.orderId === order.id);
    const batched = own.reduce((sum, b) => sum + b.quantity, 0);
    if (
      own.length > 0 &&
      batched >= orderQuantity(order) &&
      own.every((b) => b.state === 'closed')
    ) {
      return [{ kind: 'order_state', orderId: order.id, state: 'done' }];
    }
  }
  return [];
}

/**
 * Brings the book to rest after any change (plan R9): completes and reopens batches, opens the next
 * batch where spec 3.2 allows, lets open batches of active orders take matching free stock (3.3,
 * skipped with stock off), marks finished orders done, and repeats until nothing changes.
 */
export function settleBook(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  now: Date,
): BookChange[] {
  const changes: BookChange[] = [];
  let current = book;
  const limit = 10_000 + book.batches.length + book.lots.length;
  for (let round = 0; round < limit; round++) {
    const step = settleRound(current, running, now);
    if (step.length === 0) return changes;
    changes.push(...step);
    current = applyChanges(current, step);
  }
  throw new Error('The order book did not settle');
}

/**
 * Lands good parts of a run (spec 3.4, R10): on the batch the run printed for when it is open and
 * its rules accept the filaments, else on the next open batch of that order that needs the part and
 * accepts them, else in free stock.
 */
export function land(
  book: OrderBook,
  delivery: {
    batchId: string | null;
    orderId: string | null;
    partId: string;
    count: number;
    filaments: Record<string, LotFilament>;
  },
): BookChange[] {
  if (delivery.count <= 0) return [];
  const roleIds = Object.keys(delivery.filaments);
  const fits = (batch: Batch) => {
    const order = orderOf(book, batch.orderId);
    return (
      order !== undefined &&
      (order.state === 'active' || order.state === 'paused') &&
      batch.state === 'open' &&
      batch.parts.some((part) => part.partId === delivery.partId) &&
      accepts(book, order, delivery.partId, delivery.filaments, roleIds)
    );
  };
  const named = book.batches.find((b) => b.id === delivery.batchId);
  const orderId = named?.orderId ?? delivery.orderId;
  let target: Batch | undefined = named !== undefined && fits(named) ? named : undefined;
  if (target === undefined && orderId !== null) {
    target = book.batches
      .filter((b) => b.orderId === orderId && fits(b))
      .filter((b) => {
        const part = b.parts.find((p) => p.partId === delivery.partId);
        return (
          part !== undefined && part.required + part.margin - have(book, b.id, delivery.partId) > 0
        );
      })
      .sort((a, b) => a.number - b.number)[0];
  }
  const batchId = target?.id ?? null;
  return [
    {
      kind: 'move',
      from: null,
      to: keyOf({ partId: delivery.partId, batchId, filaments: delivery.filaments }),
      count: delivery.count,
      reason: 'printed',
      batchId,
    },
  ];
}

/** One line of a run's allocation (spec 3.8); `batchId: null` for parts no batch takes. */
export interface AllocationLine {
  orderId: string | null;
  batchId: string | null;
  partId: string;
  count: number;
}

/**
 * Allocates a plate version's yields to open batches (spec 3.8, plan R28). `orders` is the
 * preference order with an optional cap per part (the engine's per-order counts); null means the
 * order of spec 3.3 over every active order. Each order's open batches take parts oldest first, at
 * most their remaining and the order's cap, and only parts whose filaments their rules accept. What
 * is left comes back as one line without a batch per part.
 */
export function allocateRun(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  plate: {
    yields: Record<string, number>;
    /** The filament of each role of each part, part id → role id → filament. */
    filaments: Record<string, Record<string, LotFilament>>;
    /** The roles of each part whose filament is chosen later, at a pause; no rule judges them. */
    undecided?: Record<string, string[]>;
  },
  orders: Array<{ orderId: string; parts: Record<string, number> | null }> | null,
): AllocationLine[] {
  const preference =
    orders ?? ordersByClaim(book).map((order) => ({ orderId: order.id, parts: null }));
  const lines: AllocationLine[] = [];
  const taken = new Map<string, number>();
  for (const [partId, yielded] of Object.entries(plate.yields)) {
    let left = yielded;
    const filaments = plate.filaments[partId] ?? {};
    for (const wanted of preference) {
      if (left <= 0) break;
      const order = orderOf(book, wanted.orderId);
      if (order === undefined || order.state !== 'active') continue;
      let cap = wanted.parts === null ? Number.POSITIVE_INFINITY : (wanted.parts[partId] ?? 0);
      const undecided = plate.undecided?.[partId] ?? [];
      if (!accepts(book, order, partId, filaments, Object.keys(filaments), undecided)) continue;
      const batches = book.batches
        .filter((b) => b.orderId === order.id && b.state === 'open')
        .sort((a, b) => a.number - b.number);
      for (const batch of batches) {
        if (left <= 0 || cap <= 0) break;
        const already = taken.get(`${batch.id}:${partId}`) ?? 0;
        const room = remaining(book, running, batch.id, partId) - already;
        const count = Math.min(room, left, cap);
        if (count <= 0) continue;
        lines.push({ orderId: order.id, batchId: batch.id, partId, count });
        taken.set(`${batch.id}:${partId}`, already + count);
        left -= count;
        cap -= count;
      }
    }
    if (left > 0) lines.push({ orderId: null, batchId: null, partId, count: left });
  }
  return lines;
}

/**
 * Closes a batch (spec 3.5, R13): the required parts leave as `boxed` from the smallest lots; extras
 * go back to free stock from the largest lots, or into the box, as `extras` says per part (stock by
 * default). With stock off the extras leave as `untracked` whatever `extras` says (R33). Closing an
 * open batch boxes what it has.
 */
export function closeBatch(
  book: OrderBook,
  batchId: string,
  extras: Record<string, 'box' | 'stock'>,
  now: Date,
): BookChange[] {
  const batch = book.batches.find((b) => b.id === batchId);
  if (batch === undefined) throw new BookRuleError('not_found', 'No such batch');
  if (batch.state === 'closed') throw new BookRuleError('closed', 'The batch is closed already');
  const changes: BookChange[] = [];
  for (const part of batch.parts) {
    const lots = book.lots
      .filter((lot) => lot.batchId === batchId && lot.partId === part.partId && lot.count > 0)
      .sort(smallestFirst);
    const counts = lots.map((lot) => lot.count);
    let toBox = part.required;
    for (const [i, lot] of lots.entries()) {
      const count = Math.min(toBox, counts[i] ?? 0);
      if (count <= 0) break;
      changes.push({ kind: 'move', from: keyOf(lot), to: null, count, reason: 'boxed', batchId });
      counts[i] = (counts[i] ?? 0) - count;
      toBox -= count;
    }
    const choice = book.stock === 'off' ? 'untracked' : (extras[part.partId] ?? 'stock');
    for (const [i, lot] of [...lots.entries()].reverse()) {
      const count = counts[i] ?? 0;
      if (count <= 0) continue;
      if (choice === 'stock') {
        changes.push(...moveLot(lot, null, count, 'released', batchId));
      } else {
        changes.push({
          kind: 'move',
          from: keyOf(lot),
          to: null,
          count,
          reason: choice === 'box' ? 'boxed' : 'untracked',
          batchId,
        });
      }
    }
  }
  changes.push({ kind: 'batch_state', batchId, state: 'closed', at: now });
  return changes;
}

/** Releases every lot a batch holds back to free stock with `reason`. */
function releaseBatch(book: OrderBook, batchId: string, reason: MovementReason): BookChange[] {
  return book.lots
    .filter((lot) => lot.batchId === batchId && lot.count > 0)
    .flatMap((lot) => moveLot(lot, null, lot.count, reason, batchId));
}

/**
 * Cancels an order (spec 3.6): the lots of its open and complete batches go back to free stock;
 * closed batches stay as they are.
 */
export function cancelOrder(book: OrderBook, orderId: string): BookChange[] {
  const order = orderOf(book, orderId);
  if (order === undefined) throw new BookRuleError('not_found', 'No such order');
  return [
    ...book.batches
      .filter((b) => b.orderId === orderId && b.state !== 'closed')
      .flatMap((b) => releaseBatch(book, b.id, 'cancelled')),
    { kind: 'order_state', orderId, state: 'cancelled' },
  ];
}

/**
 * The lots an order's unclosed batches hold that `before` accepts and `after` refuses, released to
 * free stock (spec 3.6): for new rules or a new colour distance. A lot neither book can judge, as
 * while the Spoolman list is unknown, stays where it is.
 */
export function releaseRefused(before: OrderBook, after: OrderBook, orderId: string): BookChange[] {
  const old = orderOf(before, orderId);
  const updated = orderOf(after, orderId);
  if (old === undefined || updated === undefined) return [];
  const open = new Set(
    before.batches.filter((b) => b.orderId === orderId && b.state !== 'closed').map((b) => b.id),
  );
  return before.lots
    .filter((lot) => lot.batchId !== null && open.has(lot.batchId) && lot.count > 0)
    .filter((lot) => {
      const roles = Object.keys(lot.filaments);
      return (
        accepts(before, old, lot.partId, lot.filaments, roles) &&
        !accepts(after, updated, lot.partId, lot.filaments, roles)
      );
    })
    .flatMap((lot) => moveLot(lot, null, lot.count, 'released', lot.batchId));
}

/**
 * Changes an order (spec 3.6, R12). New rules release the held lots that stop matching. The quantity
 * cannot go below the closed batches (`below_closed`); below what the opened batches hold, the newest
 * unclosed batches shrink first and a batch shrunk to 0 is deleted, its lots released. Above it, the
 * newest unclosed batch grows up to the batch size and settling opens the rest. A new batch size and
 * new margins apply to batches not opened yet.
 */
export function changeOrder(
  book: OrderBook,
  orderId: string,
  change: { quantity?: number; batchSize?: number; parts?: OrderPart[] },
): BookChange[] {
  const order = orderOf(book, orderId);
  if (order === undefined) throw new BookRuleError('not_found', 'No such order');
  const changes: BookChange[] = [
    {
      kind: 'update_order',
      orderId,
      ...(change.quantity === undefined ? {} : { quantity: change.quantity }),
      ...(change.batchSize === undefined ? {} : { batchSize: change.batchSize }),
      ...(change.parts === undefined ? {} : { parts: change.parts }),
    },
  ];
  const own = book.batches.filter((b) => b.orderId === orderId).sort((a, b) => b.number - a.number);
  // The quantity below works on the book after these releases, so no lot is released twice.
  let working = book;
  if (change.parts !== undefined) {
    const updated = { ...order, parts: change.parts };
    const after = {
      ...book,
      orders: book.orders.map((o) => (o.id === orderId ? updated : o)),
    };
    const released = releaseRefused(book, after, orderId);
    changes.push(...released);
    working = applyChanges(book, released);
  }
  if (change.quantity !== undefined) {
    const closed = own.filter((b) => b.state === 'closed').reduce((sum, b) => sum + b.quantity, 0);
    if (change.quantity < closed) {
      throw new BookRuleError(
        'below_closed',
        `The quantity cannot go below the ${closed} already closed`,
      );
    }
    let excess = own.reduce((sum, b) => sum + b.quantity, 0) - change.quantity;
    for (const batch of own) {
      if (excess <= 0) break;
      if (batch.state === 'closed') continue;
      const cut = Math.min(excess, batch.quantity);
      excess -= cut;
      if (cut === batch.quantity) {
        changes.push(...releaseBatch(working, batch.id, 'released'));
        changes.push({ kind: 'delete_batch', batchId: batch.id });
      } else {
        const quantity = batch.quantity - cut;
        changes.push({
          kind: 'resize_batch',
          batchId: batch.id,
          quantity,
          parts: batchParts(book, order, quantity),
        });
      }
    }
    const newest = own.find((b) => b.state !== 'closed');
    const grow =
      newest === undefined
        ? 0
        : Math.min(-excess, (change.batchSize ?? order.batchSize) - newest.quantity);
    if (newest !== undefined && grow > 0) {
      const quantity = newest.quantity + grow;
      changes.push({
        kind: 'resize_batch',
        batchId: newest.id,
        quantity,
        parts: batchParts(book, order, quantity),
      });
    }
  }
  return changes;
}
