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
  /**
   * The shortest time a person takes to clear one printer, in seconds; 0, the default, changes
   * nothing. A visit starts earlier by this much for each of its printers ready before the last one,
   * so the last print ends while the person clears the others. It moves both times.
   */
  clearMinS?: number;
  /**
   * Print blocks by printer id (spec 5.12): the printer starts no print until `until`, or until the
   * block is lifted when `until` is null. A block that has ended (`until` not after now) changes
   * nothing.
   */
  blocks?: Record<string, { until: Date | null }>;
  /**
   * Whether a finished print on a blocked printer counts toward calling people, from the moment it
   * is ready. False, the default, leaves it out of the visits until the block ends and lists it in
   * `VisitPlan.blocked`.
   */
  blockedPrintsCall?: boolean;
}

export interface VisitPrinter {
  printer: PrinterView;
  /**
   * When the printer needs a person: since when it waits for a check, a plate or a pause (now when
   * that is unknown), else its print end. A plate that cools is ready when cooling ends, and a
   * print that runs is ready at its end plus the cooling time.
   */
  readyAt: Date;
}

export interface Visit {
  /**
   * When a person can go: the last ready time in the group, earlier by the shortest clearing time
   * of each printer before it, so nobody arrives to wait for a print; or now when that has passed.
   * The interval and the idle allowance never move it.
   */
  canGoAt: Date;
  /**
   * When the person is called: never before `canGoAt` was due and never earlier than the minimum
   * interval after the previous visit. Once passed it stays where it was, so it tells since when
   * someone should have gone. Null when the visit holds no more printers than the idle allowance,
   * even counting the groups after it: then nobody is called.
   */
  shouldGoAt: Date | null;
  /**
   * The printers of the visit, in the order they become ready: those ready at `canGoAt` and those
   * that finish while the person clears them.
   */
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
  /**
   * The printers that wait for a person but are left out of the visits because a print block is in
   * force and `blockedPrintsCall` is off (spec 5.12); empty without blocks. Once the block ends they
   * are ordinary ready printers.
   */
  blocked: VisitPrinter[];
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
 * Can go depends on the tolerance and the shortest clearing time. A visit covers the first printer to
 * need a person and every printer that becomes ready within `toleranceS` after it, and a person can go
 * when the last of them is ready. The window is measured from the first printer, from when it began to wait rather than
 * from `now`, so it does not slide while it waits and no printer waits longer than the tolerance
 * for a can-go time. When everyone in the group already waits, a person can go now, and every
 * printer waiting by then comes along. Printing printers without an estimate and printers out of
 * service are left out. With a cooling time (spec 4.1.8) a plate that cools is ready when cooling
 * ends (`coolingUntil`, or since it began to wait when that is later), and a printer still
 * printing is ready its own `coolingS` after its print ends. From M3 the scheduler's rounds (spec 4.3.4) build on the same grouping.
 *
 * With a shortest clearing time c (`clearMinS`) a person need not wait for the last printer: they
 * clear the others while it finishes. For the visit's printers ready at r1 <= r2 <= ... <= rk, a
 * person arriving at T and clearing them in that order, c each, never waits for one when
 * T >= ri - (i - 1) * c for every i; the visit's time is the largest of these. It is never before
 * the first ready time (i = 1), and with c = 0 it is rk. Arriving earlier would not end the visit
 * sooner. The can-go time is never before now.
 *
 * Should go adds the person's limits to the same time over the printers counted for the call. It is
 * never earlier than `intervalS` after the previous visit
 * (`lastVisitAt` for the first, the should-go time of the first for the one after). A call needs
 * more than `idleAllowance` printers: a smaller group counts the groups after it until it has
 * enough, and the call waits until their last printer is ready. Printers that never make enough
 * call nobody (`shouldGoAt` null), and those of them already waiting are `idleWithinAllowance`.
 * During a clearing hold (`onHold`) nobody is called at all: every `shouldGoAt` is null and
 * `idleWithinAllowance` is empty.
 *
 * A printer under a print block (`blocks`, spec 5.12) does not count while the block is in force
 * unless `blockedPrintsCall` is set: a plate to clear or a check, which could not start a print
 * before the block ends anyway, is listed in `blocked` instead, and a printing one only comes back
 * once its block has ended. A paused print still counts: it is a running print waiting for a spool,
 * which a block leaves alone (5.11). A block that has ended changes nothing.
 */
export function nextVisits(views: PrinterView[], now: Date, options: VisitOptions): VisitPlan {
  const ready: VisitPrinter[] = [];
  const blocked: VisitPrinter[] = [];
  for (const printer of views) {
    // Out of service calls nobody; leaving it latches a check (spec 4.1), and then it counts again.
    if (printer.mode === 'out_of_service') continue;
    const block = options.blocks?.[printer.id];
    const leftOut =
      block !== undefined &&
      options.blockedPrintsCall !== true &&
      (block.until === null || block.until.getTime() > now.getTime());
    if (waitsForPerson(printer)) {
      const since = (printer.waitingSince ?? now).getTime();
      const cooled = printer.coolingUntil?.getTime() ?? since;
      const entry = { printer, readyAt: new Date(Math.max(since, cooled)) };
      // A paused print is a running one waiting for a spool, which a block leaves alone (5.11).
      (leftOut && printer.state !== 'paused' ? blocked : ready).push(entry);
    } else if (printer.state === 'printing' && printer.remainingS !== null && !leftOut) {
      const end = now.getTime() + printer.remainingS * 1000;
      ready.push({ printer, readyAt: new Date(end + printer.coolingS * 1000) });
    }
  }
  blocked.sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());
  ready.sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime());

  const toleranceMs = options.toleranceS * 1000;
  const clearMs = (options.clearMinS ?? 0) * 1000;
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
  /**
   * The earliest a person can arrive for printers `from` to `to` (exclusive) and, clearing them in
   * turn in the shortest time, never wait for one.
   */
  const arrival = (from: number, to: number) => {
    let at = Number.NEGATIVE_INFINITY;
    for (let i = from; i < to; i += 1) at = Math.max(at, readyAt(i) - (i - from) * clearMs);
    return at;
  };
  /** The visit that opens with printer `start`, and where the one after it opens. */
  const visitFrom = (start: number, earliest: number): { visit: Visit; following: number } => {
    const end = windowEnd(start);
    const canGoAt = Math.max(arrival(start, end), now.getTime());
    let reached = end;
    while (reached < ready.length && readyAt(reached) <= canGoAt) reached += 1;
    let counted = end;
    while (counted - start <= allowance && counted < ready.length) counted = windowEnd(counted);
    const shouldGoAt =
      counted - start > allowance ? Math.max(arrival(start, counted), earliest) : null;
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

  if (ready.length === 0) return { next: null, after: null, idleWithinAllowance: [], blocked };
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
    blocked,
  };
}

/**
 * The visit to remind a person of now (spec 4.8.6): `next`, once its should-go time has come, with
 * the printers that already wait. With a shortest clearing time that can be before the last print of
 * the visit ends; the should-go time stays when it does, so the reminder is the same. Null when nobody is called or nothing waits, and when the visit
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
