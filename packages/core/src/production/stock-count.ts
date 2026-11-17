import type { LotFilament } from './colour-rules.ts';
import type { Batch } from './model.ts';
import { type BookChange, BookRuleError, lotFilaments, type OrderBook } from './order-book.ts';

/**
 * A lot of one part as a count sees it. Lists of them come in the stock page's order: free lots
 * first, then lots of batches in the order the batches opened.
 */
export interface CountedLot {
  /** Null for free stock. */
  batchId: string | null;
  filaments: Record<string, LotFilament>;
  count: number;
}

/** How many parts a lot gains (above 0) or loses (below 0) to reach a count. */
export interface CountStep {
  batchId: string | null;
  filaments: Record<string, LotFilament>;
  delta: number;
}

/** The one string two lots of the same colour share: their filaments in the form lots compare in. */
export function lotColourKey(filaments: Record<string, LotFilament>): string {
  return JSON.stringify(lotFilaments(filaments));
}

/** Lots grouped by colour, free and held together, the groups in the order their first lot comes. */
export function colourGroups<T extends CountedLot>(
  lots: T[],
): Array<{ filaments: Record<string, LotFilament>; lots: T[] }> {
  const groups = new Map<string, { filaments: Record<string, LotFilament>; lots: T[] }>();
  for (const lot of lots) {
    const key = lotColourKey(lot.filaments);
    const group = groups.get(key) ?? { filaments: lot.filaments, lots: [] };
    group.lots.push(lot);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * The steps that bring `lots` to the `counted` total a person made (F192). More parts go to free
 * stock, in the lot of `addTo`. Fewer come out of free lots first, in their order, then out of lots
 * of batches, the newest batch first. No lot goes below 0.
 */
export function countSteps(
  lots: CountedLot[],
  counted: number,
  addTo: Record<string, LotFilament>,
): CountStep[] {
  if (!Number.isInteger(counted) || counted < 0) {
    throw new RangeError('A count is a whole number of 0 or more');
  }
  const total = lots.reduce((sum, lot) => sum + lot.count, 0);
  if (counted > total) return [{ batchId: null, filaments: addTo, delta: counted - total }];
  const order = [
    ...lots.filter((lot) => lot.batchId === null),
    ...lots.filter((lot) => lot.batchId !== null).reverse(),
  ];
  const steps: CountStep[] = [];
  let left = total - counted;
  for (const lot of order) {
    if (left === 0) break;
    const taken = Math.min(left, lot.count);
    if (taken === 0) continue;
    steps.push({ batchId: lot.batchId, filaments: lot.filaments, delta: -taken });
    left -= taken;
  }
  return steps;
}

/** One lot of a part set to a count a person made (F198): its free parts or one batch's, of a colour. */
export interface LotCount {
  /** Null for the free parts. */
  batchId: string | null;
  filaments: Record<string, LotFilament>;
  count: number;
}

/**
 * The changes that set lots of a part to the counts a person made (F198), each lot moved alone and
 * remembering its count before and after. A count below 0 is `below_zero`, a lot named twice
 * `duplicate_colour`; a batch must exist (`batch_not_found`) and not be closed (`closed`).
 */
export function lotCountChanges(book: OrderBook, partId: string, lines: LotCount[]): BookChange[] {
  if (lines.some((line) => !Number.isInteger(line.count) || line.count < 0)) {
    throw new BookRuleError('below_zero', 'A count is a whole number of 0 or more');
  }
  const keys = lines.map((line) => `${line.batchId} ${lotColourKey(line.filaments)}`);
  if (new Set(keys).size !== keys.length) {
    throw new BookRuleError('duplicate_colour', 'A lot is counted twice');
  }
  const changes: BookChange[] = [];
  for (const line of lines) {
    if (line.batchId !== null) {
      const batch = book.batches.find((candidate) => candidate.id === line.batchId);
      if (batch === undefined) throw new BookRuleError('batch_not_found', 'No such batch');
      if (batch.state === 'closed') throw new BookRuleError('closed', 'The batch is closed');
    }
    const colour = lotColourKey(line.filaments);
    const before = book.lots
      .filter(
        (lot) =>
          lot.partId === partId &&
          lot.batchId === line.batchId &&
          lotColourKey(lot.filaments) === colour,
      )
      .reduce((sum, lot) => sum + lot.count, 0);
    const delta = line.count - before;
    if (delta === 0) continue;
    const key = { partId, batchId: line.batchId, filaments: lotFilaments(line.filaments) };
    changes.push({
      kind: 'move',
      from: delta < 0 ? key : null,
      to: delta < 0 ? null : key,
      count: Math.abs(delta),
      reason: 'corrected',
      batchId: line.batchId,
      counted: { from: before, to: line.count, scope: 'lot' },
    });
  }
  return changes;
}

/** Free parts an open batch takes as the book settles (spec 3.3), for one batch and colour. */
export interface FreeTake {
  /** Null for a batch the settling opens, which has no id yet. */
  batchId: string | null;
  orderId: string;
  batchNumber: number;
  filaments: Record<string, LotFilament>;
  count: number;
}

/**
 * The free parts of `partId` that open batches take in `settling`, the changes that settle `book`:
 * a person who counted loose parts can put these in the batch's box (F198).
 */
export function freePartsTaken(
  book: OrderBook,
  settling: BookChange[],
  partId: string,
): FreeTake[] {
  const opened = new Map<string, Batch>();
  const takes = new Map<string, FreeTake>();
  for (const change of settling) {
    if (change.kind === 'open_batch') opened.set(change.batch.id, change.batch);
    if (
      change.kind !== 'move' ||
      change.reason !== 'reserved' ||
      change.from?.batchId !== null ||
      change.from.partId !== partId ||
      change.to?.batchId == null
    ) {
      continue;
    }
    const batchId = change.to.batchId;
    const batch = book.batches.find((b) => b.id === batchId) ?? opened.get(batchId);
    if (batch === undefined) continue;
    const key = `${batchId} ${lotColourKey(change.from.filaments)}`;
    const take = takes.get(key) ?? {
      batchId: opened.has(batchId) ? null : batchId,
      orderId: batch.orderId,
      batchNumber: batch.number,
      filaments: change.from.filaments,
      count: 0,
    };
    takes.set(key, { ...take, count: take.count + change.count });
  }
  return [...takes.values()];
}
