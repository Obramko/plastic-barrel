import type { OrderState } from './production/model.ts';
import type { WalkPlate } from './queue-walk.ts';
import type { Queue, QueueRow } from './queues.ts';
import type { Span } from './visit.ts';

/** A plate as the rough end counts it: its print time and how many of each part it gives. */
export interface EndPlate extends WalkPlate {
  yields: Record<string, number>;
}

export interface RoughEndInput {
  now: Date;
  /** A location's or a printer's queues in their order. */
  queues: Queue[];
  plates: ReadonlyMap<string, EndPlate>;
  orders: ReadonlyMap<string, OrderState>;
  /** How many printers of the location or the printer itself print a plate; at least 1 counts. */
  printersFor(plate: EndPlate): number;
  /** Windows when someone is at the location, from now on, merged. */
  presence: Span[];
  /**
   * The share of time the printers printed lately, 0 to 1 (spec 14.1a); the hours a queue needs are
   * divided by it. 1 without history.
   */
  busyShare: number;
}

/** A queue's rough end (spec 14.1a). */
export interface RoughEnd {
  /** When the queue's last plate is about done; null beyond the presence that is known. */
  at: Date | null;
  /** Printing the queue's own rows still need, in seconds, on one printer. */
  printS: number;
  plates: number;
  /** For a queue that ends without people: the nights it takes. */
  nights?: number;
}

/** Plates and printer-seconds a row still needs, with its first variant that has a print time. */
function rowWork(
  row: QueueRow,
  plates: ReadonlyMap<string, EndPlate>,
): { plate: EndPlate; count: number } | null {
  const plate = row.plateIds
    .map((id) => plates.get(id))
    .find((candidate) => candidate !== undefined && candidate.printS !== null);
  if (plate === undefined) return null;
  let count = 0;
  for (const [partId, progress] of Object.entries(row.progress)) {
    const yieldOf = plate.yields[partId] ?? 0;
    if (progress.left > 0 && yieldOf > 0)
      count = Math.max(count, Math.ceil(progress.left / yieldOf));
  }
  return count === 0 ? null : { plate, count };
}

/**
 * Advances through presence windows from `from` until `needS` seconds of presence have passed;
 * null when the known windows run out first.
 */
function throughPresence(presence: Span[], from: Date, needS: number): Date | null {
  let left = needS * 1000;
  for (const window of presence) {
    const start = Math.max(window.from.getTime(), from.getTime());
    const end = window.to.getTime();
    if (end <= start) continue;
    if (end - start >= left) return new Date(start + left);
    left -= end - start;
  }
  return left <= 0 ? from : null;
}

/** The start of the presence window that ends the `nights`-th night from `now`. */
function afterNights(presence: Span[], now: Date, nights: number): Date | null {
  const starts = presence.map((w) => w.from).filter((from) => from > now);
  if (nights <= 0) return now;
  return starts[nights - 1] ?? null;
}

/**
 * Each queue's rough end (spec 14.1a, owner's method B): a queue that ends while someone is here
 * takes presence hours, one that ends without people one plate per fitting printer per night, one
 * without an end condition any hour. Within each kind the queues and groups before take the time
 * first, and the hours are divided by the share of time the printers printed lately. Rows of a
 * paused order and done rows add nothing.
 */
export function roughEnds(input: RoughEndInput): Map<string, RoughEnd> {
  const share = Math.min(1, Math.max(0.1, input.busyShare));
  const ends = new Map<string, RoughEnd>();
  let hereS = 0;
  let awayNights = 0;
  let anyS = 0;
  for (const queue of input.queues) {
    let printS = 0;
    let plates = 0;
    let wallS = 0;
    let nights = 0;
    for (const row of queue.rows) {
      if (row.done) continue;
      if (row.orderId !== null && input.orders.get(row.orderId) !== 'active') continue;
      const work = rowWork(row, input.plates);
      if (work === null) continue;
      const each = work.plate.printS ?? 0;
      const printers = Math.max(1, input.printersFor(work.plate));
      printS += each * work.count;
      plates += work.count;
      wallS += (each * work.count) / printers / share;
      nights += Math.ceil(work.count / printers / share);
    }
    if (plates === 0) {
      ends.set(queue.id, { at: null, printS: 0, plates: 0 });
      continue;
    }
    if (queue.ends === 'here') {
      hereS += wallS;
      ends.set(queue.id, { at: throughPresence(input.presence, input.now, hereS), printS, plates });
    } else if (queue.ends === 'away') {
      awayNights += nights;
      ends.set(queue.id, {
        at: afterNights(input.presence, input.now, awayNights),
        printS,
        plates,
        nights: awayNights,
      });
    } else {
      anyS += wallS;
      ends.set(queue.id, { at: new Date(input.now.getTime() + anyS * 1000), printS, plates });
    }
  }
  return ends;
}
