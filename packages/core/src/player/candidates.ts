import { conditionsHold } from '../queue-conditions.ts';
import type { PartProgress, Queue, QueueRow } from '../queues.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePlate,
  DecidePrinter,
  NothingWhy,
  PassedQueue,
} from './model.ts';
import { nothingWhy, walkFrom } from './walk.ts';

/**
 * What the rows still need after the printers decided earlier in the same run took their plates
 * (spec 7.4): parts left by part id, per row on its own account (`capLeftOf`), and per order under
 * `orderKey` (shared order counter spec 5.5). A row missing here has what its progress says.
 */
export type RowLeft = Map<string, Record<string, number>>;

/** One variant a printer could start now (spec 7.2 step 3). */
export interface Candidate {
  row: QueueRow;
  rowId: string;
  queueId: string;
  group: number;
  plateId: string;
  versionId: string;
  /** Parts its plate gives, by part id. */
  yields: Record<string, number>;
  /** When the print begins: after heating, or when the block the printer is under ends. */
  printAt: Date;
  endsAt: Date;
  /** When a visit can take it: its end plus the printer's cooling. */
  readyAt: Date;
  /** Its row's place in the group and its own place in the row; the last word (rule 4). */
  rowIndex: number;
  variantIndex: number;
}

export interface CandidateSet {
  /** The queue the candidates come from; null when there are none. */
  queueId: string | null;
  group: number | null;
  candidates: Candidate[];
  /** The queues walked before the one taken, or every queue when none was taken. */
  passedOver: PassedQueue[];
  /** Why there are no candidates; null when there are. */
  why: NothingWhy | null;
}

/** What a row still needs: its progress, less what earlier decisions of this run took. */
export function leftOf(row: QueueRow, left: RowLeft): Record<string, number> {
  const own = left.get(row.id);
  const order = row.orderId === null ? undefined : left.get(orderKey(row.orderId));
  if (own === undefined && order === undefined) {
    return Object.fromEntries(
      Object.entries(row.progress).map(([partId, part]) => [partId, part.left]),
    );
  }
  return Object.fromEntries(
    Object.entries(row.progress).map(([partId, part]) => {
      const ownLeft = own?.[partId] ?? capLeftOf(part);
      const orderLeft = part.order === undefined ? ownLeft : (order?.[partId] ?? part.order.left);
      return [partId, Math.min(ownLeft, orderLeft)];
    }),
  );
}

/**
 * Where a `RowLeft` keeps what an order still needs by part during a run, so a plate taken from one
 * row from the order lowers what every row from it still needs (shared order counter spec 5.5).
 */
export function orderKey(orderId: string): string {
  return `order:${orderId}`;
}

/**
 * What a row may still take on its own account: its left on a row outside orders; on a row from an
 * order, what its cap leaves, or the order's whole need for an uncapped row, which never limits it.
 */
export function capLeftOf(part: PartProgress): number {
  if (part.order === undefined) return part.left;
  if (part.target === null) return part.order.needed;
  return Math.max(0, part.target - part.made - part.printing);
}

/**
 * Counts a plate of `yields` as printing for `row` (spec 7.4): it lowers what the row still has on
 * its own account and, for a row from an order, what the order still needs for every row from it.
 */
export function takeLeft(left: RowLeft, row: QueueRow, yields: Record<string, number>): void {
  const own: Record<string, number> = {
    ...Object.fromEntries(
      Object.entries(row.progress).map(([partId, part]) => [partId, capLeftOf(part)]),
    ),
    ...left.get(row.id),
  };
  const key = row.orderId === null ? null : orderKey(row.orderId);
  const order: Record<string, number> = { ...(key === null ? {} : left.get(key)) };
  for (const [partId, count] of Object.entries(yields)) {
    const part = row.progress[partId];
    if (part === undefined) continue;
    own[partId] = Math.max(0, (own[partId] ?? 0) - count);
    if (part.order !== undefined) {
      order[partId] = Math.max(0, (order[partId] ?? part.order.left) - count);
    }
  }
  left.set(row.id, own);
  if (key !== null && Object.keys(order).length > 0) left.set(key, order);
}

/** Whether a plate printing from `printAt` and ready at `readyAt` passes the queue's conditions. */
export function passes(
  queue: Queue,
  plateId: string,
  printAt: Date,
  endsAt: Date,
  readyAt: Date,
  location: DecideLocation | undefined,
  printer: DecidePrinter,
): boolean {
  return conditionsHold(queue.conditions, {
    plateId,
    printAt,
    endsAt,
    readyAt,
    location,
    printer,
    teams: queue.teams,
  });
}

/**
 * When a print of this version started by this decision would begin: after heating, never before a
 * block ends. The next pass of the file it prints begins as soon as the one under way ends.
 */
export function printStart(
  printer: DecidePrinter,
  now: Date,
  plate: Pick<DecidePlate, 'versionId'>,
): Date {
  const from = printer.loop?.freeAt ?? now;
  if (printer.loop !== undefined && printer.loop.versionId === plate.versionId) return from;
  const heated = from.getTime() + printer.startS * 1000;
  return new Date(Math.max(heated, printer.block?.endsAt.getTime() ?? 0));
}

/** When a person can take the plate of a print that ends at `endsAt`; at once when it clears itself. */
export function plateReadyAt(
  printer: Pick<DecidePrinter, 'coolingS'>,
  plate: Pick<DecidePlate, 'clearsItself'> | undefined,
  endsAt: Date,
): Date {
  const coolingS = plate?.clearsItself === true ? 0 : printer.coolingS;
  return new Date(endsAt.getTime() + coolingS * 1000);
}

/**
 * The candidates of a ready printer (spec 7.2): the first open queue in its walk order, in it the
 * first group with a row that still needs parts and a variant that fits the printer (6.5) and passes
 * the queue's conditions (6.1); the candidates are those variants of that group. The queues the farm
 * walked before the ones in `queueIds` ({11.6b}) come first among the passed over.
 */
export function candidatesOf(
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
): CandidateSet {
  const walked = printer.walked ?? [];
  const walk = walkFrom(printer, input, left);
  if (walk.queueId === null) {
    const passedOver = [...walked, ...walk.passedOver];
    return { queueId: null, group: null, candidates: [], passedOver, why: nothingWhy(passedOver) };
  }
  return {
    queueId: walk.queueId,
    group: walk.group,
    candidates: walk.candidates,
    passedOver: [...walked, ...walk.passedOver],
    why: null,
  };
}
