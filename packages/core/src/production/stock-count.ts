import type { LotFilament } from './colour-rules.ts';
import { lotFilaments } from './order-book.ts';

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
