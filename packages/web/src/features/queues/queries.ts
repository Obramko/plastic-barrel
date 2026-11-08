import type { PrinterView } from '../../app/api.ts';
import type { Order, Queue } from '../production/queries.ts';

export { QUEUES_KEY, type Queue, queuesQuery } from '../production/queries.ts';

/** What a queue does with the parts of an order. */
export type PartsOrder = Queue['partsOrder'];

/** The orders in work (active or paused) of each queue, by the queue's id. */
export function openOrderCounts(orders: readonly Order[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const order of orders) {
    if (order.state === 'done' || order.state === 'cancelled') continue;
    counts.set(order.queueId, (counts.get(order.queueId) ?? 0) + 1);
  }
  return counts;
}

/** Every order of a queue, finished and cancelled ones too: what a deletion moves. */
export function orderCount(orders: readonly Order[], queueId: string): number {
  return orders.filter((order) => order.queueId === queueId).length;
}

/** The printers of the list that no queue lists as one it serves. */
export function printersServingNothing(
  printers: readonly PrinterView[],
  queues: readonly Queue[],
): PrinterView[] {
  const serving = new Set(queues.flatMap((queue) => queue.printerIds));
  return printers.filter((printer) => !serving.has(printer.id));
}

/** The queues of the list a printer serves, in the list's order. */
export function queuesOfPrinter(queues: readonly Queue[], printerId: string): Queue[] {
  return queues.filter((queue) => queue.printerIds.includes(printerId));
}

/** Whether two lists of ids hold the same ids, in any order. */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}
