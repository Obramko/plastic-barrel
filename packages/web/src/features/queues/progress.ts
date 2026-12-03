import type { QueueRow } from './queries.ts';

/**
 * What a part's left counts against: the target of a row outside orders, the cap of a capped row
 * from an order, or the order's required count plus margin for an uncapped one (shared order counter
 * spec 7.1, 7.2).
 */
export function progressWhole(part: QueueRow['progress'][string]): number {
  return part.target ?? part.order?.needed ?? 0;
}
