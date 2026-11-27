import type { Queue, QueueRow } from '../queues.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  NothingWhy,
  PassedQueue,
} from './model.ts';
import { nothingWhy, walkFrom } from './walk.ts';

/**
 * What the rows still need after the printers decided earlier in the same run took their plates
 * (spec 7.4): parts left by part id, per row. A row missing here has what its progress says.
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
  return (
    left.get(row.id) ??
    Object.fromEntries(Object.entries(row.progress).map(([partId, part]) => [partId, part.left]))
  );
}

/** Whether a plate ready at `readyAt` meets every condition of the queue (spec 6.1 to 6.3). */
export function passes(
  queue: Queue,
  plateId: string,
  endsAt: Date,
  readyAt: Date,
  location: DecideLocation | undefined,
  printer: DecidePrinter,
): boolean {
  const presenceEnd = location?.presenceEnd ?? null;
  if (queue.ends === 'here' && (presenceEnd === null || readyAt > presenceEnd)) return false;
  if (queue.ends === 'away' && presenceEnd !== null && readyAt <= presenceEnd) return false;
  if (queue.spoolLasts && !printer.spoolLasts(plateId, endsAt)) return false;
  return true;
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
