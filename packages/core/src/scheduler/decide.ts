import {
  blockedMs,
  blockedStretches,
  firstFree,
  nextStretch,
  stretchAt,
} from '../blocks/blocks.ts';
import type { BlockedStretch } from '../blocks/model.ts';
import { localDate } from '../local-time.ts';
import type { PowerHold } from '../power.ts';
import { earliestSlot } from '../power.ts';
import type { Presence } from '../presence/model.ts';
import { printTimeS } from '../production/print-time.ts';
import type { ReadyEntry } from '../visit.ts';
import type { SchedulerVisit } from '../visits/model.ts';
import { clearedAt, pauseAction, valuesInForce, visitsFor } from '../visits/visits.ts';
import {
  type Candidate,
  candidatesFor,
  consume,
  type Demand,
  demandOf,
  surplus,
  waitReasonFor,
} from './candidates.ts';
import { farmPlan, setupS, visitsHavePrice } from './farm-plan.ts';
import { placeMeasurement } from './measurement.ts';
import type {
  DecideOptions,
  Decision,
  FollowUp,
  MeasureDecision,
  Option,
  PassedOver,
  Rule,
  SchedulerInput,
  SchedulerPlate,
  SchedulerPrinter,
  SkippedPlate,
  StartDecision,
} from './model.ts';

const MS = 1000;
const MINUTE_MS = 60_000;
/** Presence is known at least this far ahead; a print after the last window idles until here (SQ6). */
const VISIT_HORIZON_MS = 48 * 3_600_000;
/** How far ahead the step expands print blocks. */
const BLOCK_HORIZON_MS = 8 * 86_400_000;

/** How many plates a chain plays on past its follow-up to reach the common span (17.9). */
const MAX_EXTRA_PLATES = 8;

const ms = (at: Date) => at.getTime();
const date = (time: number) => new Date(time);

/** When pre-heat may begin and the print may be sent. */
interface Start {
  heatAt: number;
  /** The print waits for this even when the bed is hot sooner: the end of a blocked stretch. */
  printFrom: number;
  /** The start waits for an explicit confirmation after a block that does not start by itself. */
  awaitsConfirmation: boolean;
}

/** One plate played forward. */
interface Run {
  heatAt: number;
  printAt: number;
  runoutAt: number | null;
  /** The spool is changed before the start: the pause at the runout would pass the limit (17.6). */
  spoolFirst: boolean;
  endsAt: number;
  clearAt: number | null;
  visitAt: number | null;
  visitLatestAt: number | null;
  idleS: number;
  /** Visits the location would not have without this plate, and their price (18.3). */
  addedVisits: number;
  visitCostS: number;
  spoolAfterG: number | null;
  /** The visits this plate's finishes make, with those already known. */
  visits: SchedulerVisit[] | null;
}

/** A print the step expects to end, with the parts it yields, for visits and same-part visits. */
interface Finish {
  /** When it is ready to clear: its end plus the printer's cooling time. */
  at: number;
  parts: string[];
  locationId: string;
}

interface StepContext {
  input: SchedulerInput;
  now: number;
  /** Prints known to end: busy printers, locked reservations and the choices made so far. */
  finishes: Finish[];
  atRisk: Set<string>;
  lookahead: boolean;
  allowed: DecideOptions['allowed'];
  /** Blocked stretches per printer id, for the days the step can see. */
  stretches: Map<string, BlockedStretch[]>;
  /**
   * The power holds a follow-up plate sees: those of the step, plus the pre-heats of the plates
   * likely to follow on the printers that chose before. A forecast never delays a real start.
   */
  forecastHolds: PowerHold[];
  /** How many visits a location has from a set of finishes alone, kept for the run. */
  visitCounts: Map<string, number>;
}

/** The end of a stretch; a stretch without an end lasts forever. */
function endOf(stretch: BlockedStretch): number {
  return stretch.to === null ? Number.POSITIVE_INFINITY : ms(stretch.to);
}

/** The location's presence. */
function presenceAt(input: SchedulerInput, locationId: string): Presence[] {
  return input.presence.filter((stretch) => stretch.locationId === locationId);
}

/** The id a finish goes by in a visit; a printer's own entries use the printer's id. */
const finishId = (index: number) => `finish:${index}`;

/** The visits of a location from its presence and the known finishes, plus `extra` ready times. */
function visitsWith(
  context: StepContext,
  locationId: string,
  extra: ReadyEntry[],
): SchedulerVisit[] | null {
  const { input } = context;
  return visitsFor({
    presence: presenceAt(input, locationId),
    farmValues: input.farmValues,
    people: input.people,
    ready: [
      ...context.finishes.flatMap((finish, index): ReadyEntry[] =>
        finish.locationId === locationId
          ? [{ id: finishId(index), readyAt: date(finish.at), action: 'clear' }]
          : [],
      ),
      ...extra,
    ],
    lastVisitAt: input.lastVisitAt[locationId] ?? null,
    now: input.now,
  });
}

/** How many visits the location has from the known finishes alone. */
function visitsWithout(context: StepContext, locationId: string): number {
  const key = `${locationId}|${context.finishes
    .flatMap((finish) => (finish.locationId === locationId ? [finish.at] : []))
    .join(',')}`;
  let count = context.visitCounts.get(key);
  if (count === undefined) {
    count = visitsWith(context, locationId, [])?.length ?? 0;
    context.visitCounts.set(key, count);
  }
  return count;
}

/**
 * The first moment at or after `at` when a bed may heat (scheduler spec 5.3, 5.4). Inside a stretch
 * that starts prints by itself, that is its last `preheatBeforeEndMin` minutes. After a stretch
 * that does not, the start waits for a confirmation: from `confirmedAt` if someone gave one, else
 * from the end of the stretch, flagged as waiting. Null inside a stretch without an end.
 */
function heatFrom(
  stretches: BlockedStretch[],
  confirmedAt: number | null,
  at: number,
): { at: number; awaitsConfirmation: boolean } | null {
  let time = at;
  let awaitsConfirmation = false;
  for (let step = 0; step < 16; step += 1) {
    const stretch = stretchAt(stretches, date(time));
    if (stretch === null) return { at: time, awaitsConfirmation };
    const end = endOf(stretch);
    if (!Number.isFinite(end)) return null;
    if (stretch.policy.autoStartAfter) {
      const opens = end - stretch.policy.preheatBeforeEndMin * MINUTE_MS;
      if (time >= opens) return { at: time, awaitsConfirmation };
      time = opens;
    } else if (confirmedAt === null) {
      time = end;
      awaitsConfirmation = true;
    } else {
      time = Math.max(end, confirmedAt);
    }
  }
  return null;
}

function startAt(
  stretches: BlockedStretch[],
  confirmedAt: number | null,
  printer: SchedulerPrinter,
  at: number,
): Start | null {
  const heat = heatFrom(stretches, confirmedAt, at);
  if (heat === null) return null;
  const free = firstFree(stretches, date(heat.at + printer.preheatS * MS));
  if (free === null) return null;
  return { heatAt: heat.at, printFrom: ms(free), awaitsConfirmation: heat.awaitsConfirmation };
}

/** The spool change a runout at `at` asks of a person. */
function swapOf(printer: SchedulerPrinter, at: number): ReadyEntry {
  return { id: printer.id, readyAt: date(at), action: 'spool_change' };
}

/**
 * Plays one plate forward: pre-heat, print with the printer's own start mesh, a spool swap if it
 * runs out, cooling, and the visit that clears it. Blocked time is never idle. When the pause from
 * a runout to the swap would last longer than `runoutIdleMaxS`, or no visit swaps it while there is
 * a limit, the spool is changed before the start and the plate plays with a full one (scheduler
 * spec 17.6).
 */
function run(
  printer: SchedulerPrinter,
  plate: SchedulerPlate,
  start: Start,
  spoolG: number | null,
  runoutIdleMaxS: number,
  context: StepContext,
): Run {
  const { input } = context;
  const stretches = context.stretches.get(printer.id) ?? [];
  const horizonEnd = context.now + VISIT_HORIZON_MS;
  const visits = (extra: ReadyEntry[]) => visitsWith(context, printer.locationId, extra);
  const blocked = (from: number, to: number) => blockedMs(stretches, date(from), date(to));
  const { heatAt } = start;
  const printAt = Math.max(heatAt + printer.preheatS * MS, start.printFrom);
  let runoutAt: number | null = null;
  let spoolFirst = false;
  let swapIdleS = 0;
  const printS = printTimeS(plate);
  let endsAt = printAt + (printS + printer.startMeshS) * MS;
  let spoolAfterG = spoolG === null ? null : spoolG - plate.filamentG;
  const fullG = printer.spool?.initialG ?? input.fullSpoolG;
  if (spoolG !== null && spoolG < plate.filamentG) {
    // The sensor pauses the print; it waits for the next visit to get a new spool (spec 4.5.7).
    const runout = printAt + Math.floor((printS * Math.max(0, spoolG)) / plate.filamentG) * MS;
    const swap = clearedAt(printer.id, visits([swapOf(printer, runout)]), 'spool_change');
    const swapAt = swap === null ? Math.max(horizonEnd, runout) : ms(swap.doneAt);
    const tooLong =
      swap === null ? Number.isFinite(runoutIdleMaxS) : swapAt - runout > runoutIdleMaxS * MS;
    if (tooLong) {
      spoolFirst = true;
      spoolAfterG = fullG - plate.filamentG;
    } else {
      runoutAt = runout;
      swapIdleS = (swapAt - runout - blocked(runout, swapAt)) / MS;
      endsAt += swapAt - runout;
      spoolAfterG = fullG - (plate.filamentG - Math.max(0, spoolG));
    }
  }
  const readyAt = endsAt + printer.coolingS * MS;
  const clear: ReadyEntry = { id: printer.id, readyAt: date(readyAt), action: 'clear' };
  const played = visits(runoutAt === null ? [clear] : [swapOf(printer, runoutAt), clear]);
  const cleared = clearedAt(printer.id, played);
  // After the last known window nobody is known to come, so it idles until the horizon ends, never
  // for free (SQ6). The wait is the walk's too: the first printer of a group waits for the group.
  const until = cleared === null ? Math.max(horizonEnd, readyAt) : ms(cleared.doneAt);
  const clearIdleS = (until - readyAt - blocked(readyAt, until)) / MS;
  // A visit the plate adds has a price; one it shares with other printers is already paid (18.3).
  const priceS =
    cleared === null
      ? 0
      : (valuesInForce(
          {
            presence: presenceAt(input, printer.locationId),
            farmValues: input.farmValues,
            people: input.people,
          },
          cleared.visitAt,
        ).visitCostS ?? 0);
  const addedVisits =
    priceS === 0 || played === null
      ? 0
      : Math.max(0, played.length - visitsWithout(context, printer.locationId));
  return {
    heatAt,
    printAt,
    runoutAt,
    spoolFirst,
    endsAt,
    clearAt: cleared === null ? null : ms(cleared.doneAt),
    visitAt: cleared === null ? null : ms(cleared.visitAt),
    visitLatestAt: cleared === null ? null : ms(cleared.latestAt),
    idleS: clearIdleS + swapIdleS,
    addedVisits,
    visitCostS: addedVisits * priceS,
    spoolAfterG,
    visits: played,
  };
}

/**
 * Whether two options rank level before cost: an `onlyAtRisk` step or a step out of free-time
 * work, like a priority step, costs N.
 */
function samePriority(a: Option, b: Option): boolean {
  return (
    a.deadlineAtRisk === b.deadlineAtRisk &&
    a.onlyAtRisk === b.onlyAtRisk &&
    a.freeTime === b.freeTime &&
    a.queuePriority === b.queuePriority &&
    a.orderPriority === b.orderPriority
  );
}

/**
 * What options of one priority are compared by: idle time, the time spent on pre-heat, start mesh
 * and cooling, and the price of the visits added (18.3, 18.10).
 */
const totalS = (o: Option) => o.costS + o.setupS + o.visitCostS;

/**
 * What `next` saves against `pick`. Within one priority visits count; a step between priorities
 * weighs idle time alone, so a visit never makes priority give way (scheduler spec 18.3).
 */
function savedBy(pick: Option, next: Option): number {
  return samePriority(pick, next) ? totalS(pick) - totalS(next) : pick.costS - next.costS;
}

/** How many parts the plate gives to orders: among equals the larger plate wins (18.5). */
const partsOf = (o: Option) =>
  o.allocation.reduce(
    (sum, share) => sum + Object.values(share.parts).reduce((n, count) => n + count, 0),
    0,
  );

function compareOptions(a: Option, b: Option): number {
  return (
    Number(b.deadlineAtRisk) - Number(a.deadlineAtRisk) ||
    Number(b.onlyAtRisk) - Number(a.onlyAtRisk) ||
    Number(b.freeTime) - Number(a.freeTime) ||
    a.queuePriority - b.queuePriority ||
    a.orderPriority - b.orderPriority ||
    b.kitsShort - a.kitsShort ||
    totalS(a) - totalS(b) ||
    Number(b.samePartInVisit) - Number(a.samePartInVisit) ||
    a.surplus - b.surplus ||
    partsOf(b) - partsOf(a) ||
    a.plateId.localeCompare(b.plateId) ||
    a.orderId.localeCompare(b.orderId)
  );
}

/**
 * Whether a plate called at `laterAt` is still taken by the visit of `option`: across a night the
 * same morning visit, inside a window a delay of at most the tolerance.
 */
function sameVisit(option: Option, laterAt: Date | null): boolean {
  return (
    option.visitLatestAt !== null && laterAt !== null && ms(laterAt) <= ms(option.visitLatestAt)
  );
}

/**
 * Whether `next` going first costs `pick` nothing: the plate likely to follow `next` is `pick`'s
 * own, and it is still taken by the visit that would clear it if it started now (SQ1).
 */
function free(pick: Option, next: Option): boolean {
  const after = next.followUp;
  return (
    after !== null &&
    after.plateId === pick.plateId &&
    after.orderId === pick.orderId &&
    sameVisit(pick, after.visitAt)
  );
}

/**
 * The idle-versus-priority rule (scheduler spec 6.3) over options sorted by `compareOptions`. From
 * the highest-ranked option down: an option replaces the current pick when it saves at least
 * `thresholdS` of idle time against it, or saves any while the pick still follows it and reaches
 * the same visit (SQ1). Nothing replaces an order whose deadline is at risk except another one.
 */
function stepByStep(ranked: Option[], thresholdS: number): { index: number; free: boolean } {
  let current = 0;
  let wasFree = false;
  for (let index = 1; index < ranked.length; index += 1) {
    const pick = ranked[current] as Option;
    const next = ranked[index] as Option;
    if (pick.deadlineAtRisk && !next.deadlineAtRisk) break;
    const savedS = savedBy(pick, next);
    if (savedS <= 0) continue;
    if (savedS >= thresholdS) {
      current = index;
      wasFree = false;
    } else if (free(pick, next)) {
      current = index;
      wasFree = true;
    }
  }
  return { index: current, free: wasFree };
}

/**
 * The other walk (SQ2): the cheapest option that saves at least `thresholdS` against the top-ranked
 * one, or any idle time while the top one follows it and reaches the same visit.
 */
function cheapestSaving(ranked: Option[], thresholdS: number): { index: number; free: boolean } {
  const top = ranked[0] as Option;
  let best = { index: 0, free: false };
  ranked.forEach((option, index) => {
    if (index === 0 || (top.deadlineAtRisk && !option.deadlineAtRisk)) return;
    const savedS = savedBy(top, option);
    if (savedS <= 0 || (savedS < thresholdS && !free(top, option))) return;
    if (totalS(option) < totalS(ranked[best.index] as Option)) {
      best = { index, free: savedS < thresholdS };
    }
  });
  return best;
}

/** The pick under the printer's swap strategy; `priority_only` keeps pure priority (H8). */
function pickIndex(ranked: Option[], printer: SchedulerPrinter): { index: number; free: boolean } {
  const { swapStrategy, swapThresholdS } = printer.settings;
  if (swapStrategy === 'priority_only') return { index: 0, free: false };
  return swapStrategy === 'cheapest_saving'
    ? cheapestSaving(ranked, swapThresholdS)
    : stepByStep(ranked, swapThresholdS);
}

/** Whether spool timing comes first at the printer's location now (scheduler spec 8.4, H31). */
function spoolTimingFirst(context: StepContext, locationId: string): boolean {
  const { input } = context;
  if (input.runoutPolicy === 'spool_timing_first') return true;
  const zone = input.zones[locationId] ?? input.farmZone;
  return (input.avoidRunoutsOn[locationId] ?? []).includes(localDate(input.now, zone));
}

/**
 * Under spool timing first, the options whose spool would run out while nobody is at the location
 * leave the list, unless nothing else is left.
 */
function bySpoolTiming(
  ranked: Option[],
  printer: SchedulerPrinter,
  context: StepContext,
): { ranked: Option[]; left: Option[] } {
  if (!spoolTimingFirst(context, printer.locationId)) return { ranked, left: [] };
  const presence = presenceAt(context.input, printer.locationId);
  const attended = (o: Option) =>
    o.runoutAt === null ||
    presence.some(
      (p) => ms(p.from) <= ms(o.runoutAt as Date) && ms(o.runoutAt as Date) <= ms(p.to),
    );
  const kept = ranked.filter(attended);
  if (kept.length === 0) return { ranked, left: [] };
  return { ranked: kept, left: ranked.filter((o) => !attended(o)) };
}

/** Whether a stretch marked free covers `at` at the location (scheduler spec 17.4). */
function freeAt(input: SchedulerInput, locationId: string, at: number): boolean {
  return input.presence.some(
    (p) => p.locationId === locationId && p.free === true && ms(p.from) <= at && at < ms(p.to),
  );
}

/**
 * While nobody on site is free, a hassle plate for an order not at risk leaves the list unless
 * nothing else is left (scheduler spec 17.5).
 */
function byHassle(ranked: Option[]): { ranked: Option[]; left: Option[] } {
  const busy = (o: Option) => o.hassle === 'hassle' && !o.freeTime && !o.deadlineAtRisk;
  const kept = ranked.filter((o) => !busy(o));
  if (kept.length === 0) return { ranked, left: [] };
  return { ranked: kept, left: ranked.filter(busy) };
}

/** Where a played option leaves the printer, so its chain can be played on (scheduler spec 17.9). */
interface Tail {
  spoolAfterG: number | null;
  demandAfter: Demand;
  /** When it is ready to clear. */
  readyAt: number;
  /** The visits this plate alone adds, and their price. */
  addedVisits: number;
  visitCostS: number;
  parts: string[];
  /** The option likely to follow it, as the lookahead played it. */
  next: Option | null;
}

/** The tail of every option built in a decision run, kept beside the public `Option`. */
const tails = new WeakMap<Option, Tail>();

/** The follow-up of an option as decisions show it. */
function followUpOf(pick: Option | null): FollowUp | null {
  return pick === null
    ? null
    : {
        plateId: pick.plateId,
        orderId: pick.orderId,
        heatAt: pick.heatAt,
        endsAt: pick.endsAt,
        clearAt: pick.clearAt,
        visitAt: pick.visitAt,
        idleS: pick.idleS,
      };
}

/**
 * The options with their chains played over the same span (scheduler spec 17.9). The span ends
 * when the latest two-plate chain of any option is cleared. A chain that is cleared earlier plays
 * on, plate by plate under the same rule without lookahead, until it reaches that end, runs out of
 * work or has played `MAX_EXTRA_PLATES` more. Idle time counts only up to the end; a plate whose
 * wait crosses it counts the share before it.
 */
function equalSpans(printer: SchedulerPrinter, options: Option[], context: StepContext): Option[] {
  if (!context.lookahead) return options;
  const lastClear = (o: Option) => {
    const last = tails.get(o)?.next ?? o;
    return last.clearAt === null ? null : ms(last.clearAt);
  };
  const ends = options.flatMap((o) => {
    const end = lastClear(o);
    return end === null ? [] : [end];
  });
  if (ends.length === 0) return options;
  const spanEnd = Math.max(...ends);
  const horizonEnd = context.now + VISIT_HORIZON_MS;
  const counted = (o: Option) => {
    const ready = tails.get(o)?.readyAt ?? ms(o.endsAt);
    if (ready >= spanEnd) return 0;
    const until = o.clearAt === null ? Math.max(horizonEnd, ready) : ms(o.clearAt);
    return until <= spanEnd ? o.idleS : (o.idleS * (spanEnd - ready)) / (until - ready);
  };
  // A plate's own visits count when it is cleared inside the span.
  const visited = (o: Option) => {
    const tail = tails.get(o);
    const inSpan = tail !== undefined && o.clearAt !== null && ms(o.clearAt) <= spanEnd;
    return inSpan
      ? { addedVisits: tail.addedVisits, visitCostS: tail.visitCostS }
      : { addedVisits: 0, visitCostS: 0 };
  };
  const finishOf = (tail: Tail): Finish => ({
    at: tail.readyAt,
    parts: tail.parts,
    locationId: printer.locationId,
  });
  return options.map((o) => {
    const first = tails.get(o);
    let last = first?.next ?? o;
    let costS = counted(o) + (first?.next == null ? 0 : counted(first.next));
    const chain = [o, ...(first?.next == null ? [] : [first.next])];
    const finishes = first === undefined ? [] : [finishOf(first)];
    for (let extra = 0; extra < MAX_EXTRA_PLATES; extra += 1) {
      const tail = tails.get(last);
      if (tail === undefined || last.clearAt === null || ms(last.clearAt) >= spanEnd) break;
      if (last !== o) finishes.push(finishOf(tail));
      const next = nextOptionAt(printer, ms(last.clearAt), tail.spoolAfterG, tail.demandAfter, {
        ...context,
        finishes: [...context.finishes, ...finishes],
      });
      if (next === null) break;
      costS += counted(next);
      chain.push(next);
      last = next;
    }
    const visits = chain.map(visited);
    return {
      ...o,
      costS,
      setupS: chain.reduce((sum, plate) => sum + setupS(printer, plate, spanEnd), 0),
      addedVisits: visits.reduce((sum, v) => sum + v.addedVisits, 0),
      visitCostS: visits.reduce((sum, v) => sum + v.visitCostS, 0),
      spanEndsAt: date(spanEnd),
    };
  });
}

/**
 * The balanced kits key (scheduler spec 9.4, 17.10): for a lead order in a queue set to balanced
 * kits, the most kits still missing of any part the plate gives it, which for a standing need is
 * the distance to its stock target; else 0.
 */
function kitsShortOf(candidate: Candidate, demand: Demand): number {
  const { order, queue } = candidate;
  if (queue.partsOrder !== 'balanced_kits') return 0;
  const share = candidate.allocation.find((s) => s.orderId === order.id);
  const remaining = demand.get(order.id) ?? {};
  return Object.keys(share?.parts ?? {}).reduce((most, part) => {
    const perKit = order.demand.find((d) => d.partId === part)?.perKit ?? 1;
    return Math.max(most, (remaining[part] ?? 0) / perKit);
  }, 0);
}

function option(
  printer: SchedulerPrinter,
  candidate: Candidate,
  start: Start,
  spoolG: number | null,
  demand: Demand,
  context: StepContext,
): Option {
  const parts = Object.keys(candidate.plate.yields);
  const limitS = candidate.order.runoutIdleMaxS ?? printer.settings.runoutIdleMaxS;
  const played = run(printer, candidate.plate, start, spoolG, limitS, context);
  const readyAt = played.endsAt + printer.coolingS * MS;
  const ownVisit = played.visits?.find((visit) =>
    visit.printers.some((entry) => entry.printerId === printer.id && entry.action === 'clear'),
  );
  const demandAfter = consume(demand, candidate.allocation);
  const next =
    context.lookahead && played.clearAt !== null
      ? nextOptionAt(printer, played.clearAt, played.spoolAfterG, demandAfter, {
          ...context,
          finishes: [...context.finishes, { at: readyAt, parts, locationId: printer.locationId }],
        })
      : null;
  const followUp = followUpOf(next);
  const { hassle } = candidate.plate;
  const result: Option = {
    plateId: candidate.plate.id,
    orderId: candidate.order.id,
    allocation: candidate.allocation,
    queuePriority: candidate.queue.priority,
    orderPriority: candidate.order.priority,
    deadlineAtRisk: candidate.deadlineAtRisk,
    onlyAtRisk: candidate.onlyAtRisk,
    kitsShort: kitsShortOf(candidate, demand),
    hassle,
    freeTime:
      hassle === 'hassle' &&
      !candidate.deadlineAtRisk &&
      freeAt(context.input, printer.locationId, played.heatAt),
    heatAt: date(played.heatAt),
    printAt: date(played.printAt),
    runoutAt: played.runoutAt === null ? null : date(played.runoutAt),
    spoolFirst: played.spoolFirst,
    endsAt: date(played.endsAt),
    clearAt: played.clearAt === null ? null : date(played.clearAt),
    visitAt: played.visitAt === null ? null : date(played.visitAt),
    visitLatestAt: played.visitLatestAt === null ? null : date(played.visitLatestAt),
    idleS: played.idleS,
    followUp,
    costS: played.idleS + (followUp?.idleS ?? 0),
    setupS:
      setupS(printer, {
        heatAt: date(played.heatAt),
        printAt: date(played.printAt),
        endsAt: date(played.endsAt),
      }) + (next === null ? 0 : setupS(printer, next)),
    addedVisits: played.addedVisits + (next?.addedVisits ?? 0),
    visitCostS: played.visitCostS + (next?.visitCostS ?? 0),
    spanEndsAt: null,
    samePartInVisit: context.finishes.some(
      (finish, index) =>
        finish.parts.some((part) => parts.includes(part)) &&
        ownVisit?.printers.some((entry) => entry.printerId === finishId(index)) === true,
    ),
    surplus: surplus(candidate.plate, candidate.allocation),
    confirmationReasons: played.spoolFirst
      ? [...candidate.confirmationReasons, 'spool_first']
      : candidate.confirmationReasons,
  };
  tails.set(result, {
    spoolAfterG: played.spoolAfterG,
    demandAfter,
    readyAt,
    addedVisits: played.addedVisits,
    visitCostS: played.visitCostS,
    parts,
    next,
  });
  return result;
}

/**
 * Whether a plate respects every blocked stretch it reaches: it may run into one for at most the
 * stretch's overrun after it begins, less the margin (scheduler spec 5.5).
 */
function endsInTime(stretches: BlockedStretch[], o: Option, marginMs: number): boolean {
  return stretches.every(
    (stretch) =>
      ms(stretch.from) < ms(o.printAt) ||
      ms(stretch.from) >= ms(o.endsAt) ||
      ms(o.endsAt) + marginMs <= ms(stretch.from) + stretch.policy.overrunMin * MINUTE_MS,
  );
}

/** The margin each plate keeps before a block's start plus its overrun. */
function marginOf(input: SchedulerInput): (plateId: string) => number {
  const { share, minS } = input.blockMargin;
  return (plateId) => {
    const plate = input.plates.find((candidate) => candidate.id === plateId);
    const durationS = plate === undefined ? 0 : printTimeS(plate);
    return Math.max(durationS * share, minS) * MS;
  };
}

interface Tried {
  ranked: Option[];
  /** The stretch that left plates out, or the one the printer waits out. */
  stretch: BlockedStretch | null;
  skipped: SkippedPlate[];
  /** When pre-heat could have begun, before waiting for power. */
  wanted: number | null;
  /** The start waits for a start confirmation after a block. */
  awaitsConfirmation: boolean;
  /** The printer's start cost is more than its power source can take. */
  powerless: boolean;
}

/**
 * Options for a printer from `at`: those that respect the blocked stretches ahead. When none does,
 * the plates are tried again from inside the stretch that stopped them, which by its policy means
 * from its end (pre-heating in its last minutes if allowed) or once someone confirms the start
 * after it; a stretch without an end stops the search.
 */
function optionsFrom(
  printer: SchedulerPrinter,
  candidates: Candidate[],
  at: number,
  slot: (start: Start) => Start | null,
  build: (candidate: Candidate, start: Start) => Option,
  stretches: BlockedStretch[],
  confirmedAt: number | null,
  marginMs: (plateId: string) => number,
  span: (options: Option[]) => Option[] = (options) => options,
): Tried {
  let from = at;
  let deferred: { stretch: BlockedStretch; skipped: SkippedPlate[] } | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const wanted = startAt(stretches, confirmedAt, printer, from);
    if (wanted === null) break;
    const start = slot(wanted);
    if (start === null) {
      return {
        ranked: [],
        stretch: null,
        skipped: [],
        wanted: null,
        awaitsConfirmation: false,
        powerless: true,
      };
    }
    const all = candidates.map((candidate) => build(candidate, start));
    const next = nextStretch(stretches, date(start.printFrom));
    const fitsIn = (o: Option) => endsInTime(stretches, o, marginMs(o.plateId));
    const skipped = all
      .filter((o) => !fitsIn(o))
      .map((o) => ({ plateId: o.plateId, orderId: o.orderId, endsAt: o.endsAt }));
    const ranked = span(all.filter(fitsIn)).sort(compareOptions);
    if (ranked.length > 0 || next === null) {
      return {
        ranked,
        stretch: deferred?.stretch ?? (skipped.length > 0 ? next : null),
        skipped: deferred?.skipped ?? skipped,
        wanted: wanted.heatAt,
        awaitsConfirmation: start.awaitsConfirmation,
        powerless: false,
      };
    }
    deferred ??= { stretch: next, skipped };
    from = ms(next.from);
  }
  return {
    ranked: [],
    stretch: deferred?.stretch ?? stretchAt(stretches, date(at)),
    skipped: deferred?.skipped ?? [],
    wanted: null,
    awaitsConfirmation: false,
    powerless: false,
  };
}

/**
 * The earliest power slot for `printer` from `start` on, under `holds`; one that opens inside a
 * blocked stretch moves past it. Null when its start cost is more than its source can take.
 */
function powerSlot(
  printer: SchedulerPrinter,
  holds: PowerHold[],
  context: StepContext,
): (start: Start) => Start | null {
  const stretches = context.stretches.get(printer.id) ?? [];
  const source = context.input.powerSources.find((s) => s.id === printer.power?.sourceId);
  return (start) => {
    if (printer.power === null || source === undefined) return start;
    const { cost } = printer.power;
    const slotAt = (from: number) => {
      const found = earliestSlot(holds, source, cost, date(from), printer.preheatS);
      return found === null ? null : ms(found);
    };
    let heatAt = slotAt(start.heatAt);
    const allowed = heatAt === null ? null : heatFrom(stretches, null, heatAt);
    if (heatAt !== null && allowed !== null && allowed.at > heatAt) heatAt = slotAt(allowed.at);
    if (heatAt === null) return null;
    const free = firstFree(stretches, date(heatAt + printer.preheatS * MS));
    if (free === null) return null;
    return {
      heatAt,
      printFrom: Math.max(start.printFrom, ms(free)),
      awaitsConfirmation: start.awaitsConfirmation || (allowed?.awaitsConfirmation ?? false),
    };
  };
}

/**
 * What the printer would most likely print after the visit that clears it at `at`: the same rule
 * without further lookahead, pre-heating as soon as it is cleared, the blocks allow and the power
 * slots already forecast leave room.
 */
function nextOptionAt(
  printer: SchedulerPrinter,
  at: number,
  spoolG: number | null,
  demand: Demand,
  context: StepContext,
): Option | null {
  const shallow = { ...context, lookahead: false };
  const { ranked } = optionsFrom(
    printer,
    candidatesFor(printer, context.input, demand, {
      atRisk: context.atRisk,
      ...(context.allowed === undefined ? {} : { allowed: context.allowed }),
    }),
    at,
    powerSlot(printer, context.forecastHolds, context),
    (candidate, start) => option(printer, candidate, start, spoolG, demand, shallow),
    context.stretches.get(printer.id) ?? [],
    null,
    marginOf(context.input),
  );
  if (ranked.length === 0) return null;
  const { ranked: kept } = bySpoolTiming(byHassle(ranked).ranked, printer, context);
  return kept[pickIndex(kept, printer).index] as Option;
}

function ruleFor(ranked: Option[], index: number, wasFree: boolean): Rule {
  const chosen = ranked[index] as Option;
  if (ranked.length === 1) return 'only_option';
  if (index > 0) return wasFree ? 'free_swap' : 'idle_swap';
  // An order at risk went first: over a plate for no order at risk, or, all for orders at risk,
  // over one that also serves others (scheduler spec 9.7).
  const behind = (o: Option) => !o.deadlineAtRisk || (chosen.onlyAtRisk && !o.onlyAtRisk);
  if (chosen.deadlineAtRisk && ranked.some(behind)) return 'deadline';
  const above = (o: Option) =>
    !o.freeTime &&
    (o.queuePriority < chosen.queuePriority ||
      (o.queuePriority === chosen.queuePriority && o.orderPriority < chosen.orderPriority));
  if (chosen.freeTime && ranked.some(above)) return 'free_time';
  return 'priority';
}

function passedOver(ranked: Option[], index: number): PassedOver[] {
  const chosen = ranked[index] as Option;
  return ranked.flatMap((other, i): PassedOver[] => {
    if (i === index) return [];
    if (samePriority(other, chosen)) {
      return [{ option: other, reason: 'same_priority', savedS: other.costS - chosen.costS }];
    }
    if (i < index) {
      return [{ option: other, reason: 'swapped_out', savedS: other.costS - chosen.costS }];
    }
    return [{ option: other, reason: 'lower_priority', savedS: chosen.costS - other.costS }];
  });
}

type Reserved = Extract<SchedulerPrinter['state'], { kind: 'reserved' }>;

/** A bed heats for a reserved plate, the print is not sent, and a block now forbids heating. */
function preheatForbidden(printer: SchedulerPrinter, context: StepContext): boolean {
  const { state } = printer;
  if (state.kind !== 'reserved' || state.awaitsConfirmation) return false;
  if (ms(state.heatAt) > context.now || ms(state.printAt) <= context.now) return false;
  const stretches = context.stretches.get(printer.id) ?? [];
  return heatFrom(stretches, null, context.now)?.at !== context.now;
}

/**
 * A reservation whose pre-heat has begun: it holds, and the step treats it as busy (scheduler
 * spec 3.5). The exception is a block that forbids heating now while the print has not been sent:
 * the pre-heat stops (scheduler spec 5.5).
 */
function locked(
  printer: SchedulerPrinter,
  context: StepContext,
): printer is SchedulerPrinter & { state: Reserved } {
  const { state } = printer;
  // Locked once pre-heat was sent, not once `heatAt` passed: a plate refused a power slot (C1) or
  // waiting for a start confirmation has not begun to heat, and the next run replans it.
  if (state.kind !== 'reserved' || state.preheatSentAt === null) return false;
  return !preheatForbidden(printer, context);
}

/** A printer the step decides for: ready, or reserved and still open to change. */
function open(printer: SchedulerPrinter, context: StepContext): boolean {
  return (
    printer.state.kind === 'ready' ||
    (printer.state.kind === 'reserved' && !locked(printer, context))
  );
}

/**
 * When a bed measurement's heat-up could hold power on the printer's source, from now on; now for a
 * printer without a source, null when its cost is more than the source can take.
 */
function measurementSlot(
  printer: SchedulerPrinter,
  heatUpS: number,
  holds: PowerHold[],
  context: StepContext,
): number | null {
  const source = context.input.powerSources.find((s) => s.id === printer.power?.sourceId);
  if (printer.power === null || source === undefined) return context.now;
  const found = earliestSlot(holds, source, printer.power.cost, date(context.now), heatUpS);
  return found === null ? null : ms(found);
}

/**
 * When a busy printer's print is expected to end. A paused print waits for the visit that swaps
 * its spool, or looks at it when it does not wait for a spool, then runs what is left (H13): its
 * `endsAt` is read as the end if it resumed now. Without such a visit, it ends after the horizon.
 */
export function busyEnd(printer: SchedulerPrinter, input: SchedulerInput): Date {
  const { state } = printer;
  if (state.kind !== 'busy' || !state.paused) {
    return state.kind === 'busy' || state.kind === 'measuring' || state.kind === 'reserved'
      ? state.endsAt
      : input.now;
  }
  const now = ms(input.now);
  const action = pauseAction(state);
  const swap = clearedAt(
    printer.id,
    visitsFor({
      presence: presenceAt(input, printer.locationId),
      farmValues: input.farmValues,
      people: input.people,
      ready: [{ id: printer.id, readyAt: input.now, action }],
      lastVisitAt: input.lastVisitAt[printer.locationId] ?? null,
      now: input.now,
    }),
    action,
  );
  if (swap === null) return date(Math.max(ms(state.endsAt), now) + VISIT_HORIZON_MS);
  return date(ms(swap.doneAt) + Math.max(0, ms(state.endsAt) - now));
}

/** The context of one decision run: blocks expanded, demand from the orders. */
function contextFor(input: SchedulerInput, options: DecideOptions): StepContext {
  const now = ms(input.now);
  return {
    input,
    now,
    finishes: [],
    forecastHolds: [],
    visitCounts: new Map(),
    atRisk: options.atRisk ?? new Set(),
    lookahead: options.lookahead ?? true,
    allowed: options.allowed,
    stretches: new Map(
      input.printers.map((printer) => [
        printer.id,
        blockedStretches(
          { printerId: printer.id, placeId: printer.placeId, locationId: printer.locationId },
          input.blocks,
          { location: input.zones[printer.locationId] ?? input.farmZone, farm: input.farmZone },
          input.now,
          date(now + BLOCK_HORIZON_MS),
        ),
      ]),
    ),
  };
}

/**
 * One decision run (scheduler spec 3.3, 3.4): every ready printer gets a plate with a pre-heat
 * time, or a wait reason. A reservation whose pre-heat has not begun is decided again, so a
 * presence change or a new order can still move it; its parts go back into demand first. Printers
 * with fewer candidates choose first, so a flexible printer does not take the only work a narrow
 * one could do. Each choice consumes demand and power before the next printer chooses. Printers
 * that are unavailable, busy or measuring get no decision.
 *
 * Print blocks: nothing starts inside one; a plate starts only if it ends before the next one or
 * within its overrun less the margin; when nothing fits, the printer gets a plate reserved for the
 * end of the block, by its policy.
 */
function decideEach(input: SchedulerInput, options: DecideOptions = {}): Decision[] {
  const context = contextFor(input, options);
  const plateById = (id: string) => input.plates.find((plate) => plate.id === id);
  let demand: Demand = demandOf(input.orders);
  for (const allocation of options.taken ?? []) demand = consume(demand, allocation);
  const holds: PowerHold[] = [...input.powerHolds];
  const addFinish = (printer: SchedulerPrinter, endsAt: number, parts: string[]) =>
    context.finishes.push({
      at: endsAt + printer.coolingS * MS,
      parts,
      locationId: printer.locationId,
    });
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind === 'busy') addFinish(printer, ms(busyEnd(printer, input)), state.parts);
    // A plate or a check that waits takes its place in the walk of the first visit.
    if (state.kind === 'unavailable' && state.readyAt !== undefined) {
      context.finishes.push({
        at: ms(state.readyAt),
        parts: [],
        locationId: printer.locationId,
      });
    }
    if (state.kind !== 'reserved') continue;
    const plate = plateById(state.plateId);
    if (plate === undefined) continue;
    // The orders' remaining demand does not count the engine's own reservations (I17).
    if (locked(printer, context)) {
      demand = consume(demand, state.allocation);
      addFinish(printer, ms(state.endsAt), Object.keys(plate.yields));
      if (printer.power !== null) {
        holds.push({
          ...printer.power,
          from: state.heatAt,
          to: date(ms(state.heatAt) + printer.preheatS * MS),
        });
      }
    }
  }
  context.forecastHolds.push(...holds);
  const candidateOptions = {
    atRisk: context.atRisk,
    ...(options.allowed === undefined ? {} : { allowed: options.allowed }),
  };

  const ready = input.printers
    .filter((printer) => open(printer, context))
    .map((printer) => ({
      printer,
      count: candidatesFor(printer, input, demand, candidateOptions).length,
    }))
    .sort((a, b) => a.count - b.count || a.printer.name.localeCompare(b.printer.name))
    .map((entry) => entry.printer);

  const decisions: Decision[] = [];
  for (const printer of ready) {
    const stretches = context.stretches.get(printer.id) ?? [];
    const cancelsPreheat = preheatForbidden(printer, context);
    const candidates = candidatesFor(printer, input, demand, candidateOptions);
    const need = printer.measurement;
    if (candidates.length === 0) {
      // A printer with nothing to print has time for a due measurement whenever it is ready.
      const at = need?.due ? measurementSlot(printer, need.heatUpS, holds, context) : null;
      const placed =
        need === null || at === null
          ? null
          : placeMeasurement({
              need,
              at: date(at),
              now: input.now,
              stretches,
              deadlineAtRisk: false,
              sameVisit: null,
            });
      if (need !== null && at !== null && placed !== null && 'placed' in placed) {
        if (printer.power !== null) {
          holds.push({ ...printer.power, from: date(at), to: date(at + need.heatUpS * MS) });
        }
        const measure: MeasureDecision = {
          printerId: printer.id,
          kind: 'measure',
          at: placed.placed.at,
          endsAt: placed.placed.endsAt,
          reason: 'nothing_to_print',
        };
        decisions.push(measure);
        continue;
      }
      decisions.push({
        printerId: printer.id,
        kind: 'wait',
        reason: waitReasonFor(printer, input, demand),
        ...(cancelsPreheat ? { cancelsPreheat } : {}),
      });
      continue;
    }
    const spoolG = printer.spool?.remainingG ?? null;
    const tried = optionsFrom(
      printer,
      candidates,
      context.now,
      powerSlot(printer, holds, context),
      (candidate, start) => option(printer, candidate, start, spoolG, demand, context),
      stretches,
      printer.state.kind === 'reserved' && printer.state.confirmedAt !== null
        ? ms(printer.state.confirmedAt)
        : null,
      marginOf(input),
      (all) => equalSpans(printer, all, context),
    );
    if (tried.powerless) {
      decisions.push({ printerId: printer.id, kind: 'wait', reason: 'over_power_capacity' });
      continue;
    }
    const { stretch, skipped } = tried;
    const calm = byHassle(tried.ranked);
    const timed = bySpoolTiming(calm.ranked, printer, context);
    const ranked = options.rank?.(printer.id, timed.ranked, input) ?? timed.ranked;
    const left = timed.left;
    if (ranked.length === 0) {
      decisions.push({
        printerId: printer.id,
        kind: 'wait',
        reason: 'print_block',
        ...(stretch === null ? {} : { stretch }),
        cancelsPreheat,
        skipped,
      });
      continue;
    }
    const picked = pickIndex(ranked, printer);
    const before = printer.state.kind === 'reserved' ? printer.state : null;
    const minReplaceSavingS = printer.settings.reservationMinSavingS;
    // A reservation gives way only to a choice that saves enough, unless a deadline or a presence
    // change is the reason (scheduler spec 3.5).
    // A printer sees each plate once, so the plate alone finds the reserved option, whatever
    // order leads it now.
    const own = ranked.findIndex((o) => o.plateId === before?.plateId);
    const pick = ranked[picked.index] as Option;
    const reserved = ranked[own];
    // A start confirmation froze the plate: a better one changes nothing by itself (H12).
    const frozen = before?.confirmedAt != null && reserved !== undefined;
    const keep =
      !frozen &&
      reserved !== undefined &&
      own !== picked.index &&
      // A presence change lifts the minimum only where it happened.
      options.presenceChange?.locationId !== printer.locationId &&
      !(pick.deadlineAtRisk && !reserved.deadlineAtRisk) &&
      totalS(reserved) - totalS(pick) < minReplaceSavingS;
    const ownIndex = keep || frozen ? own : picked.index;
    // A plan of the farm step names the plate; a frozen plate stays (scheduler spec 18.4).
    const preferred = frozen ? undefined : options.prefer?.get(printer.id);
    const forced = preferred === undefined ? -1 : ranked.findIndex((o) => o.plateId === preferred);
    const index = forced >= 0 ? forced : ownIndex;
    const byFarm = index !== ownIndex;
    const planned = ranked[index] as Option;
    let chosen = planned;
    const plate = plateById(chosen.plateId) as SchedulerPlate;

    // A due measurement goes first when the plate after it still reaches the same visit (3.4.5).
    let measurementFirst: StartDecision['measurementFirst'] = null;
    let measurementSkipped: StartDecision['measurementSkipped'] = null;
    if (need !== null && (need.due || need.forced)) {
      const at = measurementSlot(printer, need.heatUpS, holds, context);
      if (at === null) {
        measurementSkipped = 'waiting_for_power';
      } else {
        const ends = at + (need.heatUpS + need.expectedS) * MS;
        const candidate = candidates.find(
          (c) => c.plate.id === chosen.plateId && c.order.id === chosen.orderId,
        ) as Candidate;
        // The second play starts at the measurement's end, the bed already hot (H20).
        const second = option(
          printer,
          candidate,
          { heatAt: ends, printFrom: ends, awaitsConfirmation: tried.awaitsConfirmation },
          spoolG,
          demand,
          context,
        );
        const result = placeMeasurement({
          need,
          at: date(at),
          now: input.now,
          stretches,
          deadlineAtRisk: chosen.deadlineAtRisk,
          sameVisit:
            chosen.visitAt === null ? second.visitAt === null : sameVisit(chosen, second.visitAt),
        });
        if ('placed' in result) {
          measurementFirst = result.placed;
          chosen = second;
          if (printer.power !== null) {
            holds.push({ ...printer.power, from: date(at), to: date(at + need.heatUpS * MS) });
          }
        } else {
          measurementSkipped = result.skipped;
        }
      }
    }

    demand = consume(demand, chosen.allocation);
    const { power } = printer;
    if (power !== null) {
      const hold = (from: Date) => ({
        ...power,
        from,
        to: date(ms(from) + printer.preheatS * MS),
      });
      holds.push(hold(chosen.heatAt));
      context.forecastHolds.push(hold(chosen.heatAt));
      if (chosen.followUp !== null) context.forecastHolds.push(hold(chosen.followUp.heatAt));
    }
    addFinish(printer, ms(chosen.endsAt), Object.keys(plate.yields));
    const replaces =
      before !== null && before.plateId !== chosen.plateId
        ? { plateId: before.plateId, orderId: before.orderId }
        : null;
    const decision: StartDecision = {
      printerId: printer.id,
      kind: 'start',
      chosen,
      rule: byFarm
        ? 'farm_plan'
        : frozen && own !== picked.index
          ? 'frozen'
          : keep
            ? 'kept_reservation'
            : ruleFor(ranked, index, picked.free),
      passedOver: [
        ...passedOver(ranked, index).map((entry) =>
          !byFarm && (keep || frozen) && own !== picked.index && entry.option === pick
            ? { ...entry, reason: 'kept_reservation' as const, savedS: planned.costS - pick.costS }
            : entry,
        ),
        ...left.map((o): PassedOver => ({ option: o, reason: 'runout_unattended', savedS: 0 })),
        ...calm.left.map((o): PassedOver => ({ option: o, reason: 'hassle_busy', savedS: 0 })),
      ],
      powerWaitS: Math.max(0, (ms(planned.heatAt) - (tried.wanted ?? ms(planned.heatAt))) / MS),
      thresholdS: printer.settings.swapThresholdS,
      minReplaceSavingS,
      awaitsConfirmation: tried.awaitsConfirmation || chosen.confirmationReasons.length > 0,
      confirmationReasons: [
        ...(tried.awaitsConfirmation ? (['block'] as const) : []),
        ...chosen.confirmationReasons,
      ],
      frozen,
      replaces,
      presenceChange:
        replaces !== null && options.presenceChange?.locationId === printer.locationId
          ? options.presenceChange
          : null,
      cancelsPreheat,
      stretch,
      skipped,
      measurementFirst,
      measurementSkipped,
      farmPlan: byFarm
        ? {
            plateId: (ranked[ownIndex] as Option).plateId,
            orderId: (ranked[ownIndex] as Option).orderId,
            visits: 0,
            visitsBefore: 0,
            savedS: 0,
            until: input.now,
          }
        : null,
    };
    decisions.push(decision);
  }
  return decisions;
}

/** The rules under which a pick is the top of its rank, so the farm step may move it. */
const MOVABLE: ReadonlySet<Rule> = new Set([
  'only_option',
  'priority',
  'deadline',
  'free_time',
  'kept_reservation',
]);

/**
 * The options the farm plan step may give a printer instead of its pick (scheduler spec 18.4):
 * those that rank level with it before cost, the pick first. None for a pick that came from a
 * swap or stays frozen.
 */
function alternativesOf(decision: StartDecision): Option[] {
  if (decision.frozen || !MOVABLE.has(decision.rule)) return [];
  const { chosen } = decision;
  const level = (o: Option) => samePriority(o, chosen) && o.kitsShort === chosen.kitsShort;
  return [
    chosen,
    ...decision.passedOver.flatMap((entry) =>
      (entry.reason === 'same_priority' || entry.reason === 'kept_reservation') &&
      level(entry.option)
        ? [entry.option]
        : [],
    ),
  ];
}

/**
 * One decision run (scheduler spec 3.3, 3.4, 18.4). Every open printer picks a plate as
 * `decideEach` describes. Then, when visits have a price, the farm plan step looks at the picks
 * together and may move printers to another plate of the same rank where the farm as a whole
 * idles less and is visited less. `lookahead: false` and `farmPlan: false` leave the step out.
 */
export function decide(input: SchedulerInput, options: DecideOptions = {}): Decision[] {
  const base = decideEach(input, options);
  const plans = options.farmPlan !== false && options.lookahead !== false && visitsHavePrice(input);
  if (!plans || options.prefer !== undefined) return base;
  const alternatives = new Map(
    base.flatMap((decision): Array<[string, Option[]]> => {
      const options = decision.kind === 'start' ? alternativesOf(decision) : [];
      return options.length > 1 ? [[decision.printerId, options]] : [];
    }),
  );
  return farmPlan(input, options, base, alternatives, { decideEach, busyEnd });
}

/**
 * The plate a printer would likely print next from `at`, with `spoolG` grams left and `demand`
 * to serve, without lookahead: what the visit forecast shows for busy printers (H17) and what the
 * deadline forecast replays.
 */
export function nextPlate(
  printer: SchedulerPrinter,
  at: Date,
  spoolG: number | null,
  demand: Demand,
  input: SchedulerInput,
  options: Pick<DecideOptions, 'allowed' | 'atRisk'> = {},
): FollowUp | null {
  const context = contextFor(input, { ...options, lookahead: false });
  context.forecastHolds.push(...input.powerHolds);
  return followUpOf(nextOptionAt(printer, ms(at), spoolG, demand, context));
}
