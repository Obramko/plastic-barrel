import { type Queue, type QueueRow, rowNeedsPlate } from '../queues.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePlate,
  DecidePrinter,
  NothingWhy,
  PassedQueue,
} from './model.ts';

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

function needsPlate(row: QueueRow, left: RowLeft): boolean {
  return Object.values(leftOf(row, left)).some((count) => count > 0);
}

function rowOpen(row: QueueRow, input: DecideInput): boolean {
  if (row.done) return false;
  return row.orderId === null || input.orders.get(row.orderId) === 'active';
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

function fitsPrinter(plate: DecidePlate | undefined, printer: DecidePrinter): plate is DecidePlate {
  return (
    plate !== undefined &&
    plate.versionId !== null &&
    plate.printS !== null &&
    plate.profileId === printer.profileId &&
    plate.requiredTags.every((tag) => printer.tags.includes(tag))
  );
}

type QueueVerdict =
  | { kind: 'found'; group: number; candidates: Candidate[] }
  | { kind: PassedQueue['why'] };

function judge(
  queue: Queue,
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
): QueueVerdict {
  const open = queue.rows.filter((row) => rowOpen(row, input));
  const needing = open.filter((row) => needsPlate(row, left));
  if (needing.length === 0) {
    return { kind: open.some((row) => rowNeedsPlate(row.progress)) ? 'taken' : 'empty' };
  }
  const location = input.locations.get(printer.locationId);
  const printAt = printStart(printer, input.now);
  let fitted = false;
  let colour = false;
  const groups = [...new Set(needing.map((row) => row.group))].sort((a, b) => a - b);
  for (const group of groups) {
    const rows = needing
      .filter((row) => row.group === group)
      .sort((a, b) => a.position - b.position);
    const candidates: Candidate[] = [];
    rows.forEach((row, rowIndex) => {
      const takes = printer.takes(row);
      row.plateIds.forEach((plateId, variantIndex) => {
        const plate = input.plates.get(plateId);
        if (!fitsPrinter(plate, printer)) return;
        if (!takes) {
          colour = true;
          return;
        }
        const endsAt = new Date(printAt.getTime() + (plate.printS ?? 0) * 1000);
        if (!printer.fits(printAt, endsAt)) return;
        fitted = true;
        const readyAt = new Date(endsAt.getTime() + printer.coolingS * 1000);
        if (!passes(queue, plateId, endsAt, readyAt, location, printer)) return;
        candidates.push({
          row,
          rowId: row.id,
          queueId: queue.id,
          group,
          plateId,
          versionId: plate.versionId ?? '',
          printAt,
          endsAt,
          readyAt,
          rowIndex,
          variantIndex,
        });
      });
    });
    if (candidates.length > 0) return { kind: 'found', group, candidates };
  }
  if (fitted) return { kind: 'conditions' };
  if (colour) return { kind: 'colour' };
  return { kind: 'no_fit' };
}

/** The reason a printer gets nothing, from the queues it passed over: the most telling one. */
function nothingWhy(passedOver: PassedQueue[]): NothingWhy {
  if (passedOver.length === 0) return 'no_queues';
  for (const why of ['conditions', 'colour', 'no_fit', 'taken'] as const) {
    if (passedOver.some((queue) => queue.why === why)) return why;
  }
  return 'empty';
}

/**
 * The candidates of a ready printer (spec 7.2): the first open queue in its walk order, in it the
 * first group with a row that still needs parts and a variant that fits the printer (6.5) and passes
 * the queue's conditions (6.1); the candidates are those variants of that group.
 */
export function candidatesOf(
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
): CandidateSet {
  const passedOver: PassedQueue[] = [];
  for (const queueId of printer.queueIds) {
    const queue = input.queues.get(queueId);
    if (queue === undefined) continue;
    const verdict = judge(queue, printer, input, left);
    if (verdict.kind === 'found') {
      return {
        queueId,
        group: verdict.group,
        candidates: verdict.candidates,
        passedOver,
        why: null,
      };
    }
    passedOver.push({ queueId, why: verdict.kind });
  }
  return { queueId: null, group: null, candidates: [], passedOver, why: nothingWhy(passedOver) };
}
