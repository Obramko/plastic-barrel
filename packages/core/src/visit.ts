import type { PrinterView } from './hooks.ts';

export interface VisitOptions {
  /**
   * How long after the first ready printer a visit may wait for more to finish (spec 4.3.4). A larger
   * value means fewer trips and longer idle printers.
   */
  toleranceS: number;
  /**
   * The shortest time between two visits a person wants to be called for; 0 means no limit. It moves
   * only the should-go time, never the can-go time.
   */
  intervalS: number;
  /** The last time a person acted on the farm, or null when none is known; then nothing is delayed. */
  lastVisitAt: Date | null;
  /**
   * How many printers may stand idle before anyone is called; a call needs more than this. 0, the
   * default, calls for every printer. It moves only the should-go time.
   */
  idleAllowance?: number;
  /**
   * A clearing hold is in force (spec 4.2.15): nobody is called, so every should-go time is null,
   * while the can-go times still say when the printers are ready.
   */
  onHold?: boolean;
}

export interface VisitPrinter {
  printer: PrinterView;
  /**
   * When the printer needs a person: since when it waits for a check, a plate or a pause (now when
   * that is unknown), else its print end.
   */
  readyAt: Date;
}

export interface Visit {
  /**
   * When a person can go: the last ready time in the group, so nobody leaves just before a print
   * ends, or now when everyone in the group already waits. Only the tolerance shapes it.
   */
  canGoAt: Date;
  /**
   * When the person is called: never before `canGoAt` was due and never earlier than the minimum
   * interval after the previous visit. Once passed it stays where it was, so it tells since when
   * someone should have gone. Null when the visit holds no more printers than the idle allowance,
   * even counting the groups after it: then nobody is called.
   */
  shouldGoAt: Date | null;
  /** The printers a person finds ready at `canGoAt`, in the order they became ready. */
  printers: VisitPrinter[];
}

export interface VisitPlan {
  next: Visit | null;
  /**
   * The visit after `next`, assuming the person goes when called; printers ready by then belong to
   * `next`. A person can see whether coming back soon is worth it.
   */
  after: Visit | null;
  /**
   * The waiting printers of `next` when it calls nobody, because too few are ready (the idle
   * allowance); empty whenever someone is called for them.
   */
  idleWithinAllowance: VisitPrinter[];
}

/** Whether the printer waits for a person now: a check, a plate to clear or a paused print. */
export function waitsForPerson(printer: Pick<PrinterView, 'needsCheck' | 'state'>): boolean {
  return (
    printer.needsCheck !== null || printer.state === 'awaiting_clear' || printer.state === 'paused'
  );
}

/**
 * Plans the next two visits (spec 2.1.8) with two times each: when a person can go and when they
 * should go.
 *
 * Can go depends on the tolerance alone. A visit covers the first printer to need a person and every
 * printer that becomes ready within `toleranceS` after it, and a person can go when the last of them
 * is ready. The window is measured from the first printer, from when it began to wait rather than
 * from `now`, so it does not slide while it waits and no printer waits longer than the tolerance
 * for a can-go time. When everyone in the group already waits, a person can go now, and every
 * printer waiting by then comes along. Printing printers without an estimate and printers out of
 * service are left out. From M3 the scheduler's rounds (spec 4.3.4) build on the same grouping.
 *
 * Should go adds the person's limits. It is never earlier than `intervalS` after the previous visit
 * (`lastVisitAt` for the first, the should-go time of the first for the one after). A call needs
 * more than `idleAllowance` printers: a smaller group counts the groups after it until it has
 * enough, and the call waits until their last printer is ready. Printers that never make enough
 * call nobody (`shouldGoAt` null), and those of them already waiting are `idleWithinAllowance`.
 * During a clearing hold (`onHold`) nobody is called at all: every `shouldGoAt` is null and
 * `idleWithinAllowance` is empty.
 */
export function nextVisits(views: PrinterView[], now: Date, options: VisitOptions): VisitPlan {
  const ready: VisitPrinter[] = [];
  for (const printer of views) {
    // Out of service calls nobody; leaving it latches a check (spec 4.1), and then it counts again.
    if (printer.mode === 'out_of_service') continue;
    if (waitsForPerson(printer)) {
      ready.push({ printer, readyAt: printer.waitingSince ?? now });
    } else if (printer.state === 'printing' && printer.remainingS !== null) {
      ready.push({ printer, readyAt: new Date(now.getTime() + printer.remainingS * 1000) });
    }
  }
  ready.sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());

  const toleranceMs = options.toleranceS * 1000;
  const intervalMs = options.intervalS * 1000;
  // A hold calls nobody, as if no number of printers were ever enough.
  const onHold = options.onHold === true;
  const allowance = onHold ? Number.POSITIVE_INFINITY : (options.idleAllowance ?? 0);
  const readyAt = (index: number) => (ready[index] as VisitPrinter).readyAt.getTime();
  /** Where the tolerance window that opens with printer `start` ends (exclusive). */
  const windowEnd = (start: number) => {
    const limit = readyAt(start) + toleranceMs;
    let end = start;
    while (end < ready.length && readyAt(end) <= limit) end += 1;
    return end;
  };
  /** The visit that opens with printer `start`, and where the one after it opens. */
  const visitFrom = (start: number, earliest: number): { visit: Visit; following: number } => {
    const end = windowEnd(start);
    const canGoAt = Math.max(readyAt(end - 1), now.getTime());
    let reached = end;
    while (reached < ready.length && readyAt(reached) <= canGoAt) reached += 1;
    let counted = end;
    while (counted - start <= allowance && counted < ready.length) counted = windowEnd(counted);
    const shouldGoAt =
      counted - start > allowance ? Math.max(readyAt(counted - 1), earliest) : null;
    let following = reached;
    if (shouldGoAt !== null) {
      following = Math.max(reached, counted);
      while (following < ready.length && readyAt(following) <= shouldGoAt) following += 1;
    }
    return {
      visit: {
        canGoAt: new Date(canGoAt),
        shouldGoAt: shouldGoAt === null ? null : new Date(shouldGoAt),
        printers: ready.slice(start, reached),
      },
      following,
    };
  };

  if (ready.length === 0) return { next: null, after: null, idleWithinAllowance: [] };
  const earliest =
    options.lastVisitAt === null
      ? Number.NEGATIVE_INFINITY
      : options.lastVisitAt.getTime() + intervalMs;
  const first = visitFrom(0, earliest);
  const called = first.visit.shouldGoAt;
  const after =
    first.following < ready.length
      ? visitFrom(first.following, called === null ? earliest : called.getTime() + intervalMs).visit
      : null;
  return {
    next: first.visit,
    after,
    idleWithinAllowance:
      called === null && !onHold
        ? first.visit.printers.filter((entry) => entry.readyAt.getTime() <= now.getTime())
        : [],
  };
}

/**
 * The visit to remind a person of now (spec 4.8.6): `next`, once its should-go time has come, with
 * the printers that already wait. Null when nobody is called or nothing waits, and when the visit
 * came due at the last visit itself while all its printers already waited then: the person was
 * there and left them. With a minimum interval the should-go time is always later than the last
 * visit, so printers left waiting are reminded of once the interval has passed.
 */
export function dueReminder(plan: VisitPlan, now: Date, lastVisitAt: Date | null): Visit | null {
  const visit = plan.next;
  if (visit === null || visit.shouldGoAt === null) return null;
  if (visit.shouldGoAt.getTime() > now.getTime()) return null;
  const waiting = visit.printers.filter((entry) => entry.readyAt.getTime() <= now.getTime());
  if (waiting.length === 0) return null;
  const seen = (at: Date) => lastVisitAt !== null && at.getTime() <= lastVisitAt.getTime();
  if (seen(visit.shouldGoAt) && waiting.every((entry) => seen(entry.readyAt))) return null;
  return { ...visit, printers: waiting };
}
