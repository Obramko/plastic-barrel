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
  /**
   * Plan the change of a spool that will likely run out as a reason for a visit (spool runout
   * warning design): a printing printer with a likely runout ahead (`runoutAhead`) needs a person
   * then and not at its print's end, whatever block it is under. False, the default, plans without.
   */
  runouts?: boolean;
}

export interface VisitPrinter {
  printer: PrinterView;
  /**
   * When the printer needs a person: since when it waits for a check, a plate or a pause (now when
   * that is unknown), else its print end. A plate that cools is ready when cooling ends, and a
   * print that runs is ready at its end plus the cooling time.
   */
  readyAt: Date;
  /** What the printer needs from the person. */
  action: ReadyAction;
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

/** A stretch when someone is at a location; both ends belong to it. */
export interface Span {
  from: Date;
  to: Date;
}

/**
 * What a person does at a printer on a visit: clear its plate, change the spool of a print paused
 * for one, check it, or look at a print paused for a reason the farm does not know as a runout.
 */
export type ReadyAction = 'clear' | 'spool_change' | 'check' | 'look';

/** One time a printer needs a person. */
export interface ReadyEntry {
  id: string;
  readyAt: Date;
  action: ReadyAction;
}

/**
 * The ready entries a visit may count on under a clearing hold that lasts until `until` (spec
 * 4.2.15): nobody clears a plate while it lasts, so a plate waits for the hold's end, and under a
 * hold without an end (`until` null) no visit clears it at all. Checks, spool changes and looks at a
 * paused print stay as they are.
 */
export function afterClearingHold(ready: readonly ReadyEntry[], until: Date | null): ReadyEntry[] {
  return ready.flatMap((entry) => {
    if (entry.action !== 'clear') return [entry];
    if (until === null) return [];
    return [entry.readyAt < until ? { ...entry, readyAt: until } : entry];
  });
}

/** The numbers a visit is planned with, in seconds (spec 2.1.8, scheduler design 4.6). */
export interface VisitValues {
  toleranceS: number;
  intervalS: number;
  idleAllowance: number;
  clearMinS: number;
  clearMaxS: number;
}

export interface PlanOptions extends VisitValues {
  lastVisitAt: Date | null;
  now: Date;
  onHold?: boolean;
  /**
   * Presence windows, merged and in order: null when unknown (plan as if someone were always
   * there); [] when nobody comes.
   */
  windows?: Span[] | null;
  /** The values in force at a time; the scalar fields are the default. */
  valuesAt?: (at: Date) => VisitValues;
}

export interface PlannedPrinter extends ReadyEntry {
  /** Inside a window: `readyAt`; outside: the start of the next window. */
  effectiveReadyAt: Date;
  /** Cleared, swapped or checked: the call time or its ready time, plus its place in the walk. */
  doneAt: Date;
}

export interface PlannedVisit {
  /** The first ready time it takes, or the window's start when that lies before the window. */
  opensAt: Date;
  /** As `Visit.canGoAt`. */
  canGoAt: Date;
  /** As `Visit.shouldGoAt`, and never after `windowEndsAt`. */
  shouldGoAt: Date | null;
  /** The end of the visit's window, or null without windows. */
  windowEndsAt: Date | null;
  /** The last ready time it can take: the tolerance after its opening, or its call time if later. */
  latestAt: Date;
  /** Every printer the visit takes, in the order they become ready. */
  printers: PlannedPrinter[];
}

export interface VisitsPlan {
  visits: PlannedVisit[];
  /** The waiting printers of the first visit when it calls nobody (`VisitPlan.idleWithinAllowance`). */
  idleWithinAllowance: ReadyEntry[];
  /** Ready times no window ever reaches (windows given and none after them). */
  unreached: ReadyEntry[];
}

/** A printer ready just after the farm empties (scheduler spec 4.4, main spec 2.1.8). */
export interface NearMiss {
  id: string;
  readyAt: Date;
  /** The end of the window it missed. */
  leavesAt: Date;
  /** The start of the next window, or null when none is known. */
  clearedAt: Date | null;
}

/**
 * Whether a print runs or is on its way: it prints, it warms up inside its file, or a start of the
 * manager's is under way, the one case where a printer with no job still has an end.
 */
export function printRuns(
  printer: Pick<PrinterView, 'remainingS' | 'snapshot' | 'state'>,
): boolean {
  if (printer.state === 'printing') return true;
  if (printer.state === 'paused') return false;
  return (
    printer.remainingS !== null ||
    (printer.state === 'heating' && printer.snapshot.job.state === 'printing')
  );
}

/** Whether the printer waits for a person now: a check, a plate to clear or a paused print. */
export function waitsForPerson(printer: Pick<PrinterView, 'needsCheck' | 'state'>): boolean {
  return (
    printer.needsCheck !== null || printer.state === 'awaiting_clear' || printer.state === 'paused'
  );
}

/**
 * Since when a printer that waits for a person is ready: since it began to wait (now when that is
 * unknown), or when its plate has cooled if that is later (`coolingUntil`, spec 4.1.8).
 */
export function waitingReadyAt(
  printer: Pick<PrinterView, 'waitingSince' | 'coolingUntil'>,
  now: Date,
): Date {
  const since = (printer.waitingSince ?? now).getTime();
  return new Date(Math.max(since, printer.coolingUntil?.getTime() ?? since));
}

/**
 * Whether a paused print waits for a spool (scheduler spec 4.13): it paused for a runout or for a
 * filament change, or the spool the farm knows on it has nothing left. A pause for any other reason,
 * or none the farm knows, needs a person to look rather than a spool.
 */
export function pausedForSpool(printer: Pick<PrinterView, 'pauseCause' | 'spool'>): boolean {
  if (printer.pauseCause === 'runout' || printer.pauseCause === 'filament_change') return true;
  const remainingG = printer.spool?.remainingG ?? null;
  return remainingG !== null && remainingG <= 0;
}

/** What the printer needs from a person now that it waits for one. */
function actionOf(
  printer: Pick<PrinterView, 'needsCheck' | 'state' | 'pauseCause' | 'spool'>,
): ReadyAction {
  if (printer.needsCheck !== null) return 'check';
  if (printer.state !== 'paused') return 'clear';
  return pausedForSpool(printer) ? 'spool_change' : 'look';
}

/**
 * Whether a print block keeps this printer out of the visits at `now` (spec 5.12): one is in force
 * and `blockedPrintsCall` is off. A paused print stays in whatever this says (5.11).
 */
export function leftOutByBlock(
  printerId: string,
  now: Date,
  options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): boolean {
  const block = options.blocks?.[printerId];
  return (
    block !== undefined &&
    options.blockedPrintsCall !== true &&
    (block.until === null || block.until.getTime() > now.getTime())
  );
}

/**
 * The ready times of printer views, each list in the order they become ready: `waitingReadyAt` for
 * a printer that waits for a person, and with a cooling time (spec 4.1.8) its own `coolingS` after
 * its print ends for a printer still printing. Printing printers without an estimate and printers out of service are left out.
 *
 * A printer under a print block (`blocks`, spec 5.12) does not count while the block is in force
 * unless `blockedPrintsCall` is set: a plate to clear or a check, which could not start a print
 * before the block ends anyway, is listed in `blocked` instead, and a printing one only comes back
 * once its block has ended. A paused print still counts: it is a running print waiting for a person,
 * which a block leaves alone (5.11). A block that has ended changes nothing.
 */
export function readyEntriesOf(
  views: PrinterView[],
  now: Date,
  options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): { ready: ReadyEntry[]; blocked: ReadyEntry[] } {
  const ready: ReadyEntry[] = [];
  const blocked: ReadyEntry[] = [];
  for (const printer of views) {
    // Out of service calls nobody; leaving it latches a check (spec 4.1), and then it counts again.
    if (printer.mode === 'out_of_service') continue;
    const leftOut = leftOutByBlock(printer.id, now, options);
    if (waitsForPerson(printer)) {
      const entry = {
        id: printer.id,
        readyAt: waitingReadyAt(printer, now),
        action: actionOf(printer),
      };
      // A paused print is a running one waiting for a person, which a block leaves alone (5.11).
      (leftOut && printer.state !== 'paused' ? blocked : ready).push(entry);
    } else if (printer.passes?.clearsItself === true) {
      // Its code takes the parts off, so nobody has to come (repeated G-code design 5.3).
    } else if (printRuns(printer) && printer.remainingS !== null && !leftOut) {
      const end = now.getTime() + printer.remainingS * 1000;
      ready.push({
        id: printer.id,
        readyAt: new Date(end + printer.coolingS * 1000),
        action: 'clear',
      });
    }
  }
  const byReadyAt = (a: ReadyEntry, b: ReadyEntry) => a.readyAt.getTime() - b.readyAt.getTime();
  return { ready: ready.sort(byReadyAt), blocked: blocked.sort(byReadyAt) };
}

/**
 * When a spool of the running print will likely run out, still ahead of `now`; null when it more
 * likely lasts, when that moment has passed, and for a printer that does not print or is out of
 * service.
 */
export function runoutAhead(
  printer: Pick<PrinterView, 'spoolRunout' | 'mode' | 'needsCheck' | 'state'>,
  now: Date,
): Date | null {
  const at = likelyRunoutOf(printer);
  return at !== null && at > now ? at : null;
}

/** As `runoutAhead`, also once the likely moment has passed and the print goes on. */
export function likelyRunoutOf(
  printer: Pick<PrinterView, 'spoolRunout' | 'mode' | 'needsCheck' | 'state'>,
): Date | null {
  if (printer.mode === 'out_of_service' || waitsForPerson(printer)) return null;
  return printer.spoolRunout?.likely?.at ?? null;
}

/** The ready entries with each likely runout ahead in place of its printer's print end. */
function withRunouts(ready: ReadyEntry[], views: PrinterView[], now: Date): ReadyEntry[] {
  const runouts = views.flatMap((printer): ReadyEntry[] => {
    const readyAt = runoutAhead(printer, now);
    return readyAt === null ? [] : [{ id: printer.id, readyAt, action: 'spool_change' }];
  });
  const short = new Set(runouts.map((entry) => entry.id));
  return [...ready.filter((entry) => !short.has(entry.id)), ...runouts];
}

/**
 * Plans the visits to the given ready times (spec 2.1.8, scheduler spec 4.3 to 4.6) with two times
 * each: when a person can go and when they should go. The next visit, the farm page, the bots and
 * the scheduler all read this one plan.
 *
 * Can go depends on the tolerance and the shortest clearing time. A visit covers the first printer to
 * need a person and every printer that becomes ready within `toleranceS` after it, and a person can go
 * when the last of them is ready. The window is measured from the first printer, from when it began to wait rather than
 * from `now`, so it does not slide while it waits and no printer waits longer than the tolerance
 * for a can-go time. When everyone in the group already waits, a person can go now, and every
 * printer waiting by then comes along.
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
 * (`lastVisitAt` for the first, the should-go time of the one before for the others). A call needs
 * more than `idleAllowance` printers: a smaller group counts the groups after it until it has
 * enough, and the call waits until their last printer is ready. Printers that never make enough
 * call nobody (`shouldGoAt` null), and those of them already waiting are `idleWithinAllowance`.
 * During a clearing hold (`onHold`) nobody is called at all: every `shouldGoAt` is null and
 * `idleWithinAllowance` is empty. A visit takes every printer ready by its should-go time, so the
 * visit after it opens later.
 *
 * With `windows` a ready time outside every window counts from the next window's start, or is
 * `unreached` when no window follows; a print left waiting past a window counts the same way. A
 * window's end, to the second, is inside it. It cuts the tolerance and the printers counted for a
 * call, and the should-go time stops there, so a person clears on the way out. The interval counts
 * only inside a window (SQ15): a previous visit before the window's start delays nothing, and it
 * runs from the call a visit expects rather than from a should-go time that has passed.
 *
 * `doneAt` walks the printers from the call time in ready order, `clearMaxS` each, and never starts
 * before now. `valuesAt` is read once per visit, at its opening or now if that is later.
 */
export function planVisits(ready: ReadyEntry[], options: PlanOptions): VisitsPlan {
  const now = options.now.getTime();
  const onHold = options.onHold === true;
  const windows = options.windows ?? null;
  const unreached: ReadyEntry[] = [];
  const planned: Array<{ entry: ReadyEntry; at: number; window: Span | null }> = [];
  // A print with no estimate has no end to plan around, and a NaN would disorder the sort.
  const known = ready.filter((entry) => Number.isFinite(entry.readyAt.getTime()));
  for (const entry of known.sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime())) {
    const readyAt = entry.readyAt.getTime();
    const window = windows?.find((span) => span.to.getTime() >= Math.max(readyAt, now)) ?? null;
    if (windows !== null && window === null) unreached.push(entry);
    else
      planned.push({
        entry,
        at: Math.max(readyAt, window?.from.getTime() ?? readyAt),
        window,
      });
  }
  const readyAt = (index: number) => (planned[index] as (typeof planned)[number]).at;

  /** The visit that opens with printer `start`, and where the one after it opens. */
  const visitFrom = (
    start: number,
    previous: number | null,
  ): { visit: PlannedVisit; following: number } => {
    const opensAt = readyAt(start);
    const { window } = planned[start] as (typeof planned)[number];
    const values = options.valuesAt?.(new Date(Math.max(opensAt, now))) ?? options;
    const toleranceMs = values.toleranceS * 1000;
    const clearMs = values.clearMinS * 1000;
    // A hold calls nobody, as if no number of printers were ever enough.
    const allowance = onHold ? Number.POSITIVE_INFINITY : values.idleAllowance;
    const closesAt = window?.to.getTime() ?? Number.POSITIVE_INFINITY;
    /** Where the tolerance window that opens with printer `from` ends (exclusive). */
    const groupEnd = (from: number) => {
      const limit = Math.min(readyAt(from) + toleranceMs, closesAt);
      let end = from;
      while (end < planned.length && readyAt(end) <= limit) end += 1;
      return end;
    };
    /**
     * The earliest a person can arrive for printers `start` to `to` (exclusive) and, clearing them
     * in turn in the shortest time, never wait for one.
     */
    const arrival = (to: number) => {
      let at = Number.NEGATIVE_INFINITY;
      for (let i = start; i < to; i += 1) at = Math.max(at, readyAt(i) - (i - start) * clearMs);
      return at;
    };
    const earliest =
      previous !== null && (window === null || previous >= window.from.getTime())
        ? previous + values.intervalS * 1000
        : Number.NEGATIVE_INFINITY;

    const end = groupEnd(start);
    const canGoAt = Math.max(arrival(end), now);
    let reached = end;
    while (reached < planned.length && readyAt(reached) <= canGoAt) reached += 1;
    let counted = end;
    while (
      counted - start <= allowance &&
      counted < planned.length &&
      readyAt(counted) <= closesAt
    ) {
      counted = groupEnd(counted);
    }
    const shouldGoAt =
      counted - start > allowance ? Math.min(Math.max(arrival(counted), earliest), closesAt) : null;
    let following = reached;
    if (shouldGoAt !== null) {
      following = Math.max(reached, counted);
      while (following < planned.length && readyAt(following) <= shouldGoAt) following += 1;
    }
    const callAt = Math.max(canGoAt, shouldGoAt ?? canGoAt);
    let walked = callAt;
    return {
      visit: {
        opensAt: new Date(opensAt),
        canGoAt: new Date(canGoAt),
        shouldGoAt: shouldGoAt === null ? null : new Date(shouldGoAt),
        windowEndsAt: window?.to ?? null,
        latestAt: new Date(Math.max(Math.min(opensAt + toleranceMs, closesAt), callAt)),
        printers: planned.slice(start, following).map(({ entry, at }) => {
          walked = Math.max(walked, at) + values.clearMaxS * 1000;
          return { ...entry, effectiveReadyAt: new Date(at), doneAt: new Date(walked) };
        }),
      },
      following,
    };
  };

  const visits: PlannedVisit[] = [];
  let previous = options.lastVisitAt?.getTime() ?? null;
  for (let start = 0; start < planned.length; ) {
    const { visit, following } = visitFrom(start, previous);
    visits.push(visit);
    const called = visit.shouldGoAt?.getTime() ?? null;
    if (called !== null) {
      previous = windows === null ? called : Math.max(called, visit.canGoAt.getTime());
    }
    start = following;
  }
  const first = visits[0];
  return {
    visits,
    idleWithinAllowance:
      first !== undefined && first.shouldGoAt === null && !onHold
        ? first.printers.filter((printer) => printer.readyAt.getTime() <= now)
        : [],
    unreached,
  };
}

/**
 * The printers ready shortly after a window's end, with no window around them: within `toleranceS`
 * of the end they missed (scheduler spec 4.4). `windows` as in `PlanOptions`.
 */
export function nearMisses(ready: ReadyEntry[], windows: Span[], toleranceS: number): NearMiss[] {
  return ready.flatMap((entry) => {
    const at = entry.readyAt.getTime();
    const next = windows.findIndex((window) => at <= window.to.getTime());
    const following = windows[next];
    if (following !== undefined && following.from.getTime() <= at) return [];
    const missed = windows[(next === -1 ? windows.length : next) - 1];
    if (missed === undefined || at - missed.to.getTime() > toleranceS * 1000) return [];
    return [
      {
        id: entry.id,
        readyAt: entry.readyAt,
        leavesAt: missed.to,
        clearedAt: following?.from ?? null,
      },
    ];
  });
}

/**
 * Plans the next two visits of one person (spec 2.1.8): `planVisits` over the printers' ready times
 * with no windows, so the person is called whoever is scheduled to be there (the rounds review, Q4).
 * Its printers are those the person finds at the can-go time and those that finish while they clear
 * them; a printer ready later, up to the should-go time, belongs to the visit too and so is not
 * listed in `after`.
 */
export function nextVisits(views: PrinterView[], now: Date, options: VisitOptions): VisitPlan {
  const { ready, blocked } = readyEntriesOf(views, now, options);
  const plan = planVisits(options.runouts === true ? withRunouts(ready, views, now) : ready, {
    toleranceS: options.toleranceS,
    intervalS: options.intervalS,
    idleAllowance: options.idleAllowance ?? 0,
    clearMinS: options.clearMinS ?? 0,
    clearMaxS: 0,
    lastVisitAt: options.lastVisitAt,
    now,
    onHold: options.onHold === true,
    windows: null,
  });
  const printers = new Map(views.map((printer) => [printer.id, printer]));
  const toPrinter = ({ id, readyAt, action }: ReadyEntry): VisitPrinter => ({
    printer: printers.get(id) as PrinterView,
    readyAt,
    action,
  });
  const toVisit = (visit: PlannedVisit | undefined): Visit | null => {
    if (visit === undefined) return null;
    const found = Math.max(
      visit.opensAt.getTime() + options.toleranceS * 1000,
      visit.canGoAt.getTime(),
    );
    return {
      canGoAt: visit.canGoAt,
      shouldGoAt: visit.shouldGoAt,
      printers: visit.printers.filter((entry) => entry.readyAt.getTime() <= found).map(toPrinter),
    };
  };
  return {
    next: toVisit(plan.visits[0]),
    after: toVisit(plan.visits[1]),
    idleWithinAllowance: plan.idleWithinAllowance.map(toPrinter),
    blocked: blocked.map(toPrinter),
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
