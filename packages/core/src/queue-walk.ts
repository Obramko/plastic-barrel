import type { OrderState } from './production/model.ts';
import { type Queue, type QueueRow, rowNeedsPlate } from './queues.ts';
import type { Span } from './visit.ts';

/** A plate as the walk sees it: what it fits and how long its printable version takes. */
export interface WalkPlate {
  id: string;
  profileId: string;
  requiredTags: string[];
  /** The newest version that can print; null when none can. */
  versionId: string | null;
  /** Its print time in seconds; null when unknown, which never passes a condition. */
  printS: number | null;
}

/** The printer a walk decides for. */
export interface WalkPrinter {
  profileId: string | null;
  tags: string[];
  /** Whether its loaded spools take a row's colour rules (spec 6.5); the walk never swaps a spool. */
  takes(row: Pick<QueueRow, 'rules' | 'orderId'>): boolean;
  /** Whether none of its spools runs out while nobody is there, for a print ending at `endsAt`. */
  spoolLasts(plateId: string, endsAt: Date): boolean;
}

export interface WalkInput {
  now: Date;
  printer: WalkPrinter;
  /** The queues in the order the printer walks them (`walkOrder`). */
  queues: Queue[];
  plates: ReadonlyMap<string, WalkPlate>;
  /** The state of each order a row prints for. */
  orders: ReadonlyMap<string, OrderState>;
  /**
   * When today's presence at the printer's location ends (spec 6.3, 6.3a); null when nobody is
   * expected for the rest of the day.
   */
  presenceEnd: Date | null;
  /** Seconds from the decision to the print's start: heating and the like. */
  startS?: number;
}

/** Why the walk passed over a queue: nothing to print, nothing that fits, nothing that passes. */
export type PassedOverWhy = 'empty' | 'no_fit' | 'conditions';

export interface PassedOver {
  queueId: string;
  why: PassedOverWhy;
}

/** The first fitting row of a printer (scheduler rethink spec 7.2, stage 4). */
export interface NextRow {
  queueId: string;
  rowId: string;
  plateId: string;
  versionId: string;
  group: number;
  endsAt: Date;
  passedOver: PassedOver[];
}

/**
 * The order a printer walks queues in (spec 4.5): its own Manual, its location's Manual, its other
 * queues, its location's other queues; with "only its own queues" the location's are left out.
 */
export function walkOrder(own: Queue[], location: Queue[], ownOnly: boolean): Queue[] {
  const manual = (queue: Queue) => queue.preset === 'manual';
  const byPosition = (a: Queue, b: Queue) => a.position - b.position;
  const theirs = ownOnly ? [] : location;
  return [
    ...own.filter(manual),
    ...theirs.filter(manual),
    ...own.filter((queue) => !manual(queue)).sort(byPosition),
    ...theirs.filter((queue) => !manual(queue)).sort(byPosition),
  ];
}

/**
 * When today's presence ends (spec 6.3a): the end of the window that holds `now` or begins later
 * today, carried over gaps no longer than a break. Null when nobody is expected for the rest of
 * the day. `dayEnd` is the end of today at the location.
 */
export function presenceEndOf(
  windows: Span[],
  now: Date,
  dayEnd: Date,
  breakMaxS = BREAK_MAX_S,
): Date | null {
  const sorted = [...windows].sort((a, b) => a.from.getTime() - b.from.getTime());
  const first = sorted.find((w) => w.to > now && w.from < dayEnd);
  if (first === undefined) return null;
  let end = first.to;
  for (const window of sorted) {
    if (window.from <= end) {
      if (window.to > end) end = window.to;
      continue;
    }
    if (window.from.getTime() - end.getTime() > breakMaxS * 1000 || window.from >= dayEnd) break;
    end = window.to > end ? window.to : end;
  }
  return end;
}

/** The longest gap in presence that still counts as a break within the day: two hours. */
export const BREAK_MAX_S = 2 * 3600;

type Verdict = { kind: 'next'; next: Omit<NextRow, 'passedOver'> } | { kind: PassedOverWhy };

function rowOpen(row: QueueRow, orders: ReadonlyMap<string, OrderState>): boolean {
  if (row.done || !rowNeedsPlate(row.progress)) return false;
  return row.orderId === null || orders.get(row.orderId) === 'active';
}

function judgeQueue(queue: Queue, input: WalkInput): Verdict {
  const { printer, plates, presenceEnd } = input;
  const open = queue.rows.filter((row) => rowOpen(row, input.orders));
  if (open.length === 0) return { kind: 'empty' };
  const groups = [...new Set(open.map((row) => row.group))].sort((a, b) => a - b);
  let fitted = false;
  for (const group of groups) {
    const rows = open.filter((row) => row.group === group).sort((a, b) => a.position - b.position);
    for (const row of rows) {
      if (!printer.takes(row)) continue;
      for (const plateId of row.plateIds) {
        const plate = plates.get(plateId);
        if (plate === undefined || plate.versionId === null || plate.printS === null) continue;
        if (plate.profileId !== printer.profileId) continue;
        if (!plate.requiredTags.every((tag) => printer.tags.includes(tag))) continue;
        fitted = true;
        const endsAt = new Date(input.now.getTime() + ((input.startS ?? 0) + plate.printS) * 1000);
        if (!passes(queue, plateId, endsAt, presenceEnd, printer)) continue;
        return {
          kind: 'next',
          next: {
            queueId: queue.id,
            rowId: row.id,
            plateId,
            versionId: plate.versionId,
            group,
            endsAt,
          },
        };
      }
    }
  }
  return { kind: fitted ? 'conditions' : 'no_fit' };
}

/** Whether a plate ending at `endsAt` meets every condition of the queue (spec 6.1 to 6.3). */
function passes(
  queue: Queue,
  plateId: string,
  endsAt: Date,
  presenceEnd: Date | null,
  printer: WalkPrinter,
): boolean {
  if (queue.ends === 'here' && (presenceEnd === null || endsAt > presenceEnd)) return false;
  if (queue.ends === 'away' && presenceEnd !== null && endsAt <= presenceEnd) return false;
  if (queue.spoolLasts && !printer.spoolLasts(plateId, endsAt)) return false;
  return true;
}

/**
 * The first fitting row of a printer (spec 7.2 steps 1 to 3, stage 4): the first open queue, the
 * first group with a row that needs parts and a variant that fits and passes, then the order of
 * rows and variants. Planned visits decide between candidates only in the player (stage 5). Rows of
 * a paused order are skipped. Says which queues it passed over and why.
 */
export function nextRow(input: WalkInput): { next: NextRow | null; passedOver: PassedOver[] } {
  const passedOver: PassedOver[] = [];
  for (const queue of input.queues) {
    const verdict = judgeQueue(queue, input);
    if (verdict.kind === 'next') return { next: { ...verdict.next, passedOver }, passedOver };
    passedOver.push({ queueId: queue.id, why: verdict.kind });
  }
  return { next: null, passedOver };
}
