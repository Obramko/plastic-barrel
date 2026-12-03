import { addDays, localDate } from '../local-time.ts';
import type { PartProgress, Queue, QueueRow } from '../queues.ts';
import type { Span } from '../visit.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  NothingWhy,
  PassedQueue,
} from './model.ts';
import { hereAt, type ShiftMiss, shiftFailure, shiftOn } from './shift.ts';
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

/** The ISO weekday, 1 Monday to 7 Sunday, of a calendar day such as `2026-11-28`. */
function weekday(day: string): number {
  const sunday0 = new Date(`${day}T12:00:00Z`).getUTCDay();
  return sunday0 === 0 ? 7 : sunday0;
}

/**
 * Whether a print from `printAt` to `endsAt` lies on the queue's days and inside its window (spec
 * 6.6): every day it runs on in `zone` is ticked, and it starts and ends inside the window.
 */
export function onCalendar(
  queue: Pick<Queue, 'days' | 'from' | 'to'>,
  printAt: Date,
  endsAt: Date,
  zone: string,
): boolean {
  if (queue.from != null && printAt.getTime() < queue.from.getTime()) return false;
  if (queue.to != null && endsAt.getTime() > queue.to.getTime()) return false;
  const days = queue.days;
  if (days == null || days.length === 0) return true;
  const last = localDate(endsAt, zone);
  for (let day = localDate(printAt, zone); day <= last; day = addDays(day, 1)) {
    if (!days.includes(weekday(day))) return false;
  }
  return true;
}

/** Whether a plate printing from `printAt` and ready at `readyAt` meets every condition of the queue (spec 6.1 to 6.6, and who is on shift). */
export function passes(
  queue: Queue,
  plateId: string,
  printAt: Date,
  endsAt: Date,
  readyAt: Date,
  location: DecideLocation | undefined,
  printer: DecidePrinter,
): boolean {
  return (
    passesTimes(queue, plateId, printAt, endsAt, readyAt, location, printer) &&
    shiftMiss(queue, readyAt, location) === null
  );
}

/**
 * The line of who is on shift that a plate ready at `readyAt` fails, with who is there; null when
 * the queue has no such condition or every line holds.
 */
export function shiftMiss(
  queue: Pick<Queue, 'shift'>,
  readyAt: Date,
  location: Pick<DecideLocation, 'people'> | undefined,
): ShiftMiss | null {
  if (!shiftOn(queue.shift)) return null;
  const here = hereAt(location?.people ?? [], readyAt);
  const line = shiftFailure(queue.shift, here);
  return line === null ? null : { line, readyAt, ...here };
}

/** Whether a plate meets the queue's conditions other than who is on shift (spec 6.1 to 6.6). */
export function passesTimes(
  queue: Queue,
  plateId: string,
  printAt: Date,
  endsAt: Date,
  readyAt: Date,
  location: DecideLocation | undefined,
  printer: DecidePrinter,
): boolean {
  if (!onCalendar(queue, printAt, endsAt, location?.zone ?? 'UTC')) return false;
  const presenceEnd = location?.presenceEnd ?? null;
  if (queue.ends === 'here' && (presenceEnd === null || readyAt > presenceEnd)) return false;
  if (queue.ends === 'away' && presenceEnd !== null && readyAt <= presenceEnd) return false;
  if (queue.spoolLasts && !meetsPeople(printer.runout(plateId, printAt, endsAt), location)) {
    return false;
  }
  return true;
}

/**
 * Whether a spool that may run out in `runout` runs out while someone is at the location, so it
 * lasts until people come (spec 6.1): the whole period lies inside one window of presence. A spool
 * that lasts the print meets nobody and passes.
 */
export function meetsPeople(
  runout: Span | null,
  location: Pick<DecideLocation, 'presence'> | undefined,
): boolean {
  if (runout === null) return true;
  return (location?.presence ?? []).some(
    (window) =>
      window.from.getTime() <= runout.from.getTime() && runout.to.getTime() <= window.to.getTime(),
  );
}

/** When a print started by this decision would begin: after heating, never before a block ends. */
export function printStart(printer: DecidePrinter, now: Date): Date {
  const heated = now.getTime() + printer.startS * 1000;
  return new Date(Math.max(heated, printer.block?.endsAt.getTime() ?? 0));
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
