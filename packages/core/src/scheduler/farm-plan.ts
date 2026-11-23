import { printTimeS } from '../production/print-time.ts';
import type { ReadyEntry } from '../visit.ts';
import { clearedAt, visitsFor } from '../visits/visits.ts';
import type {
  Allocation,
  DecideOptions,
  Decision,
  Option,
  SchedulerInput,
  SchedulerPrinter,
  SchedulerPrinterState,
  StartDecision,
} from './model.ts';

const MS = 1000;
/** Presence is known this far ahead; a plan is never played further (scheduler spec 4.7). */
const HORIZON_MS = 48 * 3_600_000;
/** How many plans one decision run plays forward at most. */
const MAX_PLANS = 48;
/** How many times the printers choose again while one plan is played forward. */
const MAX_RUNS = 64;
/** A plan has to save at least this much to replace another, so rounding never flips a choice. */
const MIN_GAIN_S = 60;

const ms = (at: Date) => at.getTime();

/** What the farm plan step needs of the engine; `decide.ts` hands itself in. */
export interface FarmEngine {
  /** One decision run in which every printer picks alone (scheduler spec 3.3). */
  decideEach(input: SchedulerInput, options: DecideOptions): Decision[];
  /** When a busy printer's print is expected to end. */
  busyEnd(printer: SchedulerPrinter, input: SchedulerInput): Date;
}

/**
 * What a plan costs until the end of the span: idle time, pre-heat, start mesh and cooling, and the
 * visits its plates add.
 */
interface PlanCost {
  costS: number;
  visits: number;
}

/** A plan: the plate of every printer that starts, by printer id. */
type Plan = ReadonlyMap<string, string>;

/** Whether anybody at the farm puts a price on a visit (scheduler spec 18.2). */
export function visitsHavePrice(input: SchedulerInput): boolean {
  return (
    (input.farmValues.visitCostS ?? 0) > 0 ||
    Object.values(input.people).some((person) => (person.visitCostS ?? 0) > 0)
  );
}

/**
 * How many parts an option's plate makes per hour of its printer's cycle (scheduler spec 18.9): the
 * parts it yields over pre-heat, print, start mesh, cooling and the longest clear. Idle time, visits
 * and the demand left stay out, so the number belongs to the plate on that printer, not to the
 * moment or to what other printers took.
 */
export function partsPerHour(
  option: Option,
  printer: SchedulerPrinter,
  input: SchedulerInput,
): number {
  const plate = input.plates.find((p) => p.id === option.plateId);
  const parts = Object.values(plate?.yields ?? {}).reduce((sum, count) => sum + count, 0);
  const cycleS =
    printer.preheatS +
    (plate === undefined ? 0 : printTimeS(plate)) +
    printer.startMeshS +
    printer.coolingS +
    input.farmValues.clearMaxS;
  return cycleS <= 0 ? 0 : (parts * 3600) / cycleS;
}

/**
 * The time a plate keeps its printer from printing parts: pre-heat, start mesh and cooling
 * (scheduler spec 18.10). With `untilMs`, only the part of each before that moment counts, as idle
 * time does in a span (17.9).
 */
export function setupS(
  printer: SchedulerPrinter,
  plate: { heatAt: Date; printAt: Date; endsAt: Date },
  untilMs: number | null = null,
): number {
  const within = (from: Date, lengthS: number) =>
    untilMs === null ? lengthS : Math.min(lengthS, Math.max(0, (untilMs - ms(from)) / MS));
  return (
    within(plate.heatAt, printer.preheatS) +
    within(plate.printAt, printer.startMeshS) +
    within(plate.endsAt, printer.coolingS)
  );
}

/**
 * The alternatives the step may use: for every printer, those that make at least as many parts per
 * hour as its own pick, which comes first (scheduler spec 18.9). A printer left with its pick alone
 * is not moved.
 */
function noFewerParts(
  input: SchedulerInput,
  alternatives: ReadonlyMap<string, Option[]>,
): Map<string, Option[]> {
  return new Map(
    [...alternatives].flatMap(([printerId, list]): Array<[string, Option[]]> => {
      const printer = input.printers.find((p) => p.id === printerId);
      const [own] = list;
      if (printer === undefined || own === undefined) return [];
      // A thousandth of a part per hour is rounding, not a smaller plate.
      const floor = partsPerHour(own, printer, input) - 1e-3;
      const kept = list.filter(
        (option, index) => index === 0 || partsPerHour(option, printer, input) >= floor,
      );
      return kept.length > 1 ? [[printerId, kept]] : [];
    }),
  );
}

/** Whether a printer waits for a person only, and starts like a ready one once a visit has been. */
function waitsToStart(
  state: SchedulerPrinterState,
): state is Extract<SchedulerPrinterState, { kind: 'unavailable' }> & { readyAt: Date } {
  return (
    state.kind === 'unavailable' &&
    state.readyAt !== undefined &&
    (state.reason === 'not_cleared' || state.reason === 'cooling' || state.reason === 'needs_check')
  );
}

/** Whether a reservation's bed already heats: the plate is busy to every run (3.5). */
function locked(state: SchedulerPrinterState): boolean {
  return state.kind === 'reserved' && state.preheatSentAt !== null;
}

/**
 * Plays the whole farm forward under one plan (scheduler spec 18.4). The first run gives every
 * printer the plate the plan names. After that each printer chooses again when it is cleared, by
 * the rule of section 6 without lookahead, from one demand and into one set of visits, until
 * `spanEnd`. The cost is the price of every visit the plates started before then add, plus their
 * idle time, pre-heat, start mesh and cooling up to `spanEnd`, counted as in 17.9 and 18.10.
 */
function play(
  input: SchedulerInput,
  options: DecideOptions,
  plan: Plan,
  spanEnd: number,
  engine: FarmEngine,
): PlanCost {
  const start = ms(input.now);
  const taken: Allocation[] = [...(options.taken ?? [])];
  const live = new Map(input.printers.map((printer) => [printer.id, printer.state]));
  const lastVisitAt = { ...input.lastVisitAt };
  /** When each printer chooses again: null never within the plan, NaN at the next event. */
  const freeAt = new Map<string, number | null>();
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind === 'ready' || (state.kind === 'reserved' && !locked(state))) {
      freeAt.set(printer.id, start);
    } else if (state.kind === 'measuring') {
      freeAt.set(printer.id, ms(state.endsAt));
    } else {
      freeAt.set(printer.id, null);
    }
  }
  // Busy printers and those that wait for a person are cleared by the visits their ends make
  // together, and choose from then on like the others (18.9).
  for (const locationId of new Set(input.printers.map((printer) => printer.locationId))) {
    const cleared = input.printers.flatMap((printer): ReadyEntry[] => {
      if (printer.locationId !== locationId) return [];
      const { state } = printer;
      if (state.kind === 'busy' || locked(state)) {
        const readyAt = ms(engine.busyEnd(printer, input)) + printer.coolingS * MS;
        return [{ id: printer.id, readyAt: new Date(readyAt), action: 'clear' }];
      }
      return waitsToStart(state)
        ? [{ id: printer.id, readyAt: state.readyAt, action: 'clear' }]
        : [];
    });
    const visits = visitsFor({
      presence: input.presence.filter((stretch) => stretch.locationId === locationId),
      farmValues: input.farmValues,
      people: input.people,
      ready: cleared,
      lastVisitAt: input.lastVisitAt[locationId] ?? null,
      now: input.now,
    });
    for (const { id } of cleared) {
      freeAt.set(id, clearedAt(id, visits)?.doneAt.getTime() ?? null);
    }
  }

  let costS = 0;
  let visits = 0;
  let now = start;
  for (let runs = 0; runs < MAX_RUNS; runs += 1) {
    const ready = new Set(
      [...freeAt].flatMap(([id, at]) => (at !== null && at <= now ? [id] : [])),
    );
    if (ready.size > 0) {
      const first = now === start;
      for (const printer of input.printers) {
        if (first || !ready.has(printer.id)) continue;
        const state = live.get(printer.id);
        // A reservation that ran to its end stays out of the demand.
        if (state?.kind === 'reserved') taken.push(state.allocation);
        live.set(printer.id, { kind: 'ready' });
      }
      const decisions = engine.decideEach(
        {
          ...input,
          now: new Date(now),
          printers: input.printers.map((printer) => ({
            ...printer,
            state: live.get(printer.id) ?? printer.state,
          })),
          powerHolds: input.powerHolds.filter((hold) => ms(hold.to) > now),
          lastVisitAt,
        },
        {
          lookahead: false,
          taken,
          ...(options.atRisk === undefined ? {} : { atRisk: options.atRisk }),
          ...(options.allowed === undefined ? {} : { allowed: options.allowed }),
          ...(options.rank === undefined ? {} : { rank: options.rank }),
          ...(first ? { prefer: plan } : {}),
        },
      );
      const horizonEnd = now + HORIZON_MS;
      for (const decision of decisions) {
        if (decision.kind !== 'start') {
          // It may find work once others have chosen; it looks again at the next event.
          freeAt.set(decision.printerId, Number.NaN);
          continue;
        }
        const { chosen } = decision;
        const printer = input.printers.find((p) => p.id === decision.printerId);
        const plate = input.plates.find((p) => p.id === chosen.plateId);
        const readyAt = ms(chosen.endsAt) + (printer?.coolingS ?? 0) * MS;
        // A plate started inside the span owes its visit, whenever that visit comes; its idle
        // time counts up to the end of the span.
        costS += chosen.visitCostS;
        visits += chosen.addedVisits;
        // Pre-heat, start mesh and cooling count like idle time: a shorter plate spends them on
        // fewer parts (18.10).
        if (printer !== undefined) costS += setupS(printer, chosen, spanEnd);
        if (readyAt < spanEnd) {
          const until =
            chosen.clearAt === null ? Math.max(horizonEnd, readyAt) : ms(chosen.clearAt);
          costS +=
            until <= spanEnd
              ? chosen.idleS
              : (chosen.idleS * (spanEnd - readyAt)) / (until - readyAt);
        }
        taken.push(chosen.allocation);
        live.set(decision.printerId, {
          kind: 'busy',
          endsAt: chosen.endsAt,
          plateId: chosen.plateId,
          parts: Object.keys(plate?.yields ?? {}),
          paused: false,
        });
        freeAt.set(decision.printerId, chosen.clearAt === null ? null : ms(chosen.clearAt));
      }
    }
    const later = [...freeAt.values()].filter(
      (at): at is number => at !== null && !Number.isNaN(at) && at > now,
    );
    const next = later.length === 0 ? null : Math.min(...later);
    if (next === null || next >= spanEnd) break;
    for (const [id, at] of freeAt) {
      if (at !== null && Number.isNaN(at)) freeAt.set(id, next);
      // The visit that clears a printer is the location's last one from then on.
      if (at === next) {
        const locationId = input.printers.find((p) => p.id === id)?.locationId;
        if (locationId !== undefined) lastVisitAt[locationId] = new Date(next);
      }
    }
    now = next;
  }
  return { costS, visits };
}

/**
 * The farm plan step (scheduler spec 18.4). `base` holds the printers' own picks. `levelOptions`
 * names, for every printer the step may move, the options that rank level with its pick, the
 * pick first; of those the step offers only plates that make no fewer parts per hour than the pick
 * (18.9). The step plays the farm forward under whole plans and moves printers to another of
 * their alternatives while that lowers the plan's cost: first every printer that shares a plate
 * at once, then single printers. A reserved plate gives way only for the printer's minimum saving
 * (3.5). Returns `base` when no plan is cheaper.
 */
export function farmPlan(
  input: SchedulerInput,
  options: DecideOptions,
  base: Decision[],
  levelOptions: ReadonlyMap<string, Option[]>,
  engine: FarmEngine,
): Decision[] {
  const alternatives = noFewerParts(input, levelOptions);
  if (alternatives.size === 0) return base;
  const starts = base.filter((decision): decision is StartDecision => decision.kind === 'start');
  const now = ms(input.now);
  // The plans are compared over the printers' own span (17.9): until the latest chain of two
  // plates is cleared, so a short plate and the plate after it face a long plate and its successor,
  // not a long plate cut at its first visit (18.9).
  const ends = starts
    .flatMap((decision) => [decision.chosen, ...(alternatives.get(decision.printerId) ?? [])])
    .map((option) =>
      option.visitAt === null
        ? now + HORIZON_MS
        : Math.max(ms(option.visitAt), option.spanEndsAt === null ? 0 : ms(option.spanEndsAt)),
    );
  const spanEnd = Math.min(Math.max(...ends), now + HORIZON_MS);

  const own: Plan = new Map(
    starts.map((decision) => [decision.printerId, decision.chosen.plateId]),
  );
  /** The plate each printer holds a reservation for, where the step may keep or move it. */
  const reserved = new Map<string, string>();
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind !== 'reserved' || locked(state)) continue;
    if (alternatives.get(printer.id)?.some((option) => option.plateId === state.plateId)) {
      reserved.set(printer.id, state.plateId);
    }
  }
  /** What a move away from reserved plates has to save: the largest minimum of those printers. */
  const neededS = (from: Plan, to: Plan) =>
    Math.max(
      MIN_GAIN_S,
      ...input.printers.flatMap((printer) => {
        const held = reserved.get(printer.id);
        const moves =
          held !== undefined && from.get(printer.id) === held && to.get(printer.id) !== held;
        const lifted = options.presenceChange?.locationId === printer.locationId;
        return moves && !lifted ? [printer.settings.reservationMinSavingS] : [];
      }),
    );

  const costs = new Map<string, PlanCost>();
  const keyOf = (plan: Plan) => starts.map((decision) => plan.get(decision.printerId)).join('|');
  const costOf = (plan: Plan): PlanCost | null => {
    const key = keyOf(plan);
    const known = costs.get(key);
    if (known !== undefined) return known;
    if (costs.size >= MAX_PLANS) return null;
    const cost = play(input, options, plan, spanEnd, engine);
    costs.set(key, cost);
    return cost;
  };

  const ownCost = costOf(own) as PlanCost;
  let current: Plan = new Map([...own, ...reserved]);
  let currentCost = costOf(current) as PlanCost;
  const plateIds = [...new Set([...alternatives.values()].flat().map((option) => option.plateId))];
  const offers = (printerId: string, plateId: string) =>
    alternatives.get(printerId)?.some((option) => option.plateId === plateId) === true;
  /** Plans one move away: a plate for every printer that may take it, then for one printer. */
  const movesFrom = (plan: Plan): Plan[] => [
    ...plateIds.map(
      (plateId) =>
        new Map(
          [...plan].map(([printerId, held]) => [
            printerId,
            offers(printerId, plateId) ? plateId : held,
          ]),
        ),
    ),
    ...[...alternatives].flatMap(([printerId, list]) =>
      list.map((option) => new Map([...plan, [printerId, option.plateId]])),
    ),
  ];
  for (;;) {
    let best: { plan: Plan; cost: PlanCost } | null = null;
    for (const plan of movesFrom(current)) {
      if (keyOf(plan) === keyOf(current)) continue;
      const cost = costOf(plan);
      if (cost === null) break;
      if (currentCost.costS - cost.costS < neededS(current, plan)) continue;
      if (best === null || cost.costS < best.cost.costS) best = { plan, cost };
    }
    if (best === null) break;
    current = best.plan;
    currentCost = best.cost;
  }
  if (keyOf(current) === keyOf(own)) return base;

  // Every printer gets the plate of the plan that was played, also one the step did not move: its
  // own choice may change once others took their plates from the demand.
  const proposals = new Map(starts.map((decision) => [decision.printerId, decision.chosen]));
  return engine.decideEach(input, { ...options, prefer: current }).map((decision): Decision => {
    if (decision.kind !== 'start') return decision;
    const proposal = proposals.get(decision.printerId);
    const moved = proposal !== undefined && proposal.plateId !== decision.chosen.plateId;
    if (!moved && decision.farmPlan === null) return decision;
    return {
      ...decision,
      rule: 'farm_plan',
      farmPlan: {
        plateId: moved ? proposal.plateId : (decision.farmPlan?.plateId ?? decision.chosen.plateId),
        orderId: moved ? proposal.orderId : (decision.farmPlan?.orderId ?? decision.chosen.orderId),
        visits: currentCost.visits,
        visitsBefore: ownCost.visits,
        savedS: ownCost.costS - currentCost.costS,
        until: new Date(spanEnd),
      },
    };
  });
}
