import type { ReadyEntry } from '../visit.ts';
import { blockedMs, blockedStretches, firstFree, nextStretch, stretchAt } from './blocks.ts';
import {
  type Candidate,
  candidatesFor,
  consume,
  type Demand,
  demandOf,
  surplus,
  waitReasonFor,
} from './candidates.ts';
import { placeMeasurement } from './measurement.ts';
import type {
  BlockedStretch,
  DecideOptions,
  Decision,
  FollowUp,
  MeasureDecision,
  Option,
  PassedOver,
  PowerHold,
  Presence,
  Rule,
  SchedulerInput,
  SchedulerPlate,
  SchedulerPrinter,
  SchedulerVisit,
  SkippedPlate,
  StartDecision,
} from './model.ts';
import { earliestSlot } from './power.ts';
import { localDate } from './time.ts';
import { clearedAt, pauseAction, visitsFor } from './visits.ts';

const MS = 1000;
const MINUTE_MS = 60_000;
/** Presence is known at least this far ahead; a print after the last window idles until here (SQ6). */
const VISIT_HORIZON_MS = 48 * 3_600_000;
/** How far ahead the step expands print blocks. */
const BLOCK_HORIZON_MS = 8 * 86_400_000;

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
  endsAt: number;
  clearAt: number | null;
  visitAt: number | null;
  visitLatestAt: number | null;
  idleS: number;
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
 * runs out, cooling, and the visit that clears it. Blocked time is never idle.
 */
function run(
  printer: SchedulerPrinter,
  plate: SchedulerPlate,
  start: Start,
  spoolG: number | null,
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
  let swapIdleS = 0;
  let endsAt = printAt + (plate.durationS + printer.startMeshS) * MS;
  let spoolAfterG = spoolG === null ? null : spoolG - plate.filamentG;
  if (spoolG !== null && spoolG < plate.filamentG) {
    // The sensor pauses the print; it waits for the next visit to get a new spool (spec 4.5.7).
    runoutAt = printAt + Math.floor((plate.durationS * Math.max(0, spoolG)) / plate.filamentG) * MS;
    const swap = clearedAt(printer.id, visits([swapOf(printer, runoutAt)]), 'spool_change');
    const swapAt = swap === null ? Math.max(horizonEnd, runoutAt) : ms(swap.doneAt);
    swapIdleS = (swapAt - runoutAt - blocked(runoutAt, swapAt)) / MS;
    endsAt += swapAt - runoutAt;
    spoolAfterG =
      (printer.spool?.initialG ?? input.fullSpoolG) - (plate.filamentG - Math.max(0, spoolG));
  }
  const readyAt = endsAt + printer.coolingS * MS;
  const clear: ReadyEntry = { id: printer.id, readyAt: date(readyAt), action: 'clear' };
  const played = visits(runoutAt === null ? [clear] : [swapOf(printer, runoutAt), clear]);
  const cleared = clearedAt(printer.id, played);
  // After the last known window nobody is known to come, so it idles until the horizon ends, never
  // for free (SQ6). The wait is the walk's too: the first printer of a group waits for the group.
  const until = cleared === null ? Math.max(horizonEnd, readyAt) : ms(cleared.doneAt);
  const clearIdleS = (until - readyAt - blocked(readyAt, until)) / MS;
  return {
    heatAt,
    printAt,
    runoutAt,
    endsAt,
    clearAt: cleared === null ? null : ms(cleared.doneAt),
    visitAt: cleared === null ? null : ms(cleared.visitAt),
    visitLatestAt: cleared === null ? null : ms(cleared.latestAt),
    idleS: clearIdleS + swapIdleS,
    spoolAfterG,
    visits: played,
  };
}

/** Whether two options rank level before cost: an `onlyAtRisk` step, like a priority step, costs N. */
function samePriority(a: Option, b: Option): boolean {
  return (
    a.deadlineAtRisk === b.deadlineAtRisk &&
    a.onlyAtRisk === b.onlyAtRisk &&
    a.queuePriority === b.queuePriority &&
    a.orderPriority === b.orderPriority
  );
}

function compareOptions(a: Option, b: Option): number {
  return (
    Number(b.deadlineAtRisk) - Number(a.deadlineAtRisk) ||
    Number(b.onlyAtRisk) - Number(a.onlyAtRisk) ||
    a.queuePriority - b.queuePriority ||
    a.orderPriority - b.orderPriority ||
    a.costS - b.costS ||
    Number(b.samePartInVisit) - Number(a.samePartInVisit) ||
    a.surplus - b.surplus ||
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
    const savedS = pick.costS - next.costS;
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
    const savedS = top.costS - option.costS;
    if (savedS <= 0 || (savedS < thresholdS && !free(top, option))) return;
    if (option.costS < (ranked[best.index] as Option).costS) {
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

function option(
  printer: SchedulerPrinter,
  candidate: Candidate,
  start: Start,
  spoolG: number | null,
  demand: Demand,
  context: StepContext,
): Option {
  const parts = Object.keys(candidate.plate.yields);
  const played = run(printer, candidate.plate, start, spoolG, context);
  const readyAt = played.endsAt + printer.coolingS * MS;
  const ownVisit = played.visits?.find((visit) =>
    visit.printers.some((entry) => entry.printerId === printer.id && entry.action === 'clear'),
  );
  const followUp =
    context.lookahead && played.clearAt !== null
      ? nextPlateAt(
          printer,
          played.clearAt,
          played.spoolAfterG,
          consume(demand, candidate.allocation),
          {
            ...context,
            finishes: [...context.finishes, { at: readyAt, parts, locationId: printer.locationId }],
          },
        )
      : null;
  return {
    plateId: candidate.plate.id,
    orderId: candidate.order.id,
    allocation: candidate.allocation,
    queuePriority: candidate.queue.priority,
    orderPriority: candidate.order.priority,
    deadlineAtRisk: candidate.deadlineAtRisk,
    onlyAtRisk: candidate.onlyAtRisk,
    heatAt: date(played.heatAt),
    printAt: date(played.printAt),
    runoutAt: played.runoutAt === null ? null : date(played.runoutAt),
    endsAt: date(played.endsAt),
    clearAt: played.clearAt === null ? null : date(played.clearAt),
    visitAt: played.visitAt === null ? null : date(played.visitAt),
    visitLatestAt: played.visitLatestAt === null ? null : date(played.visitLatestAt),
    idleS: played.idleS,
    followUp,
    costS: played.idleS + (followUp?.idleS ?? 0),
    samePartInVisit: context.finishes.some(
      (finish, index) =>
        finish.parts.some((part) => parts.includes(part)) &&
        ownVisit?.printers.some((entry) => entry.printerId === finishId(index)) === true,
    ),
    surplus: surplus(candidate.plate, candidate.allocation),
    confirmationReasons: candidate.confirmationReasons,
  };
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
    const durationS = input.plates.find((plate) => plate.id === plateId)?.durationS ?? 0;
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
    const ranked = all.filter(fitsIn).sort(compareOptions);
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
function nextPlateAt(
  printer: SchedulerPrinter,
  at: number,
  spoolG: number | null,
  demand: Demand,
  context: StepContext,
): FollowUp | null {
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
  const { ranked: kept } = bySpoolTiming(ranked, printer, context);
  const pick = kept[pickIndex(kept, printer).index] as Option;
  return {
    plateId: pick.plateId,
    orderId: pick.orderId,
    heatAt: pick.heatAt,
    endsAt: pick.endsAt,
    clearAt: pick.clearAt,
    visitAt: pick.visitAt,
    idleS: pick.idleS,
  };
}

function ruleFor(ranked: Option[], index: number, wasFree: boolean): Rule {
  const chosen = ranked[index] as Option;
  if (ranked.length === 1) return 'only_option';
  if (index > 0) return wasFree ? 'free_swap' : 'idle_swap';
  // An order at risk went first: over a plate for no order at risk, or, all for orders at risk,
  // over one that also serves others (scheduler spec 9.7).
  const behind = (o: Option) => !o.deadlineAtRisk || (chosen.onlyAtRisk && !o.onlyAtRisk);
  if (chosen.deadlineAtRisk && ranked.some(behind)) return 'deadline';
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
export function decide(input: SchedulerInput, options: DecideOptions = {}): Decision[] {
  const context = contextFor(input, options);
  const plateById = (id: string) => input.plates.find((plate) => plate.id === id);
  let demand: Demand = demandOf(input.orders);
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
    );
    if (tried.powerless) {
      decisions.push({ printerId: printer.id, kind: 'wait', reason: 'over_power_capacity' });
      continue;
    }
    const { stretch, skipped } = tried;
    const timed = bySpoolTiming(tried.ranked, printer, context);
    const ranked = options.rank?.(printer.id, timed.ranked) ?? timed.ranked;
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
      reserved.costS - pick.costS < minReplaceSavingS;
    const index = keep || frozen ? own : picked.index;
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
      rule:
        frozen && own !== picked.index
          ? 'frozen'
          : keep
            ? 'kept_reservation'
            : ruleFor(ranked, index, picked.free),
      passedOver: [
        ...passedOver(ranked, index).map((entry) =>
          (keep || frozen) && own !== picked.index && entry.option === pick
            ? { ...entry, reason: 'kept_reservation' as const, savedS: planned.costS - pick.costS }
            : entry,
        ),
        ...left.map((o): PassedOver => ({ option: o, reason: 'runout_unattended', savedS: 0 })),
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
    };
    decisions.push(decision);
  }
  return decisions;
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
  return nextPlateAt(printer, ms(at), spoolG, demand, context);
}
