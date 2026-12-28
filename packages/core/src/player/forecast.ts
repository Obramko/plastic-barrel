import { measurementNeedAt } from '../bed-due.ts';
import type { Queue, QueueRow } from '../queues.ts';
import type { MeasurementNeed, MeasurementSchedule } from '../scheduler/model.ts';
import type { ReadyAction, ReadyEntry } from '../visit.ts';
import type { SchedulerVisit } from '../visits/model.ts';
import { answerOf, type OutsideAnswer } from './answer.ts';
import { leftOf, orderKey, plateReadyAt, type RowLeft } from './candidates.ts';
import { farmDecide, type Pick as SchedulerPick, take } from './farm-decide.ts';
import { listOrderFor } from './list-order.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  Decision,
  PlannedVisitTime,
} from './model.ts';
import { decide } from './player.ts';
import { waitsForFilament } from './walk.ts';

/**
 * How often the forecast looks again at a printer that got nothing, since time alone moves plates
 * into and out of the conditions: ten minutes of forecast time.
 */
export const FORECAST_STEP_S = 600;

/**
 * A printer that starts nothing until a person acts on a visit: checks it, looks at its paused
 * print, or changes the spool the print paused for.
 */
export interface HeldPrinter {
  /** Since when it waits for the person; now or earlier. */
  readyAt: Date;
  action: Exclude<ReadyAction, 'clear'>;
  /**
   * How long a paused print prints on once the person has been, before its plate waits to be
   * cleared; null for a check, or for a paused print whose end is unknown, which then keeps its
   * printer for the rest of the forecast.
   */
  printsOnS: number | null;
}

/** A controlled bed measurement the forecast expects (spec 10.6, bed level 6.2). */
export interface PlannedMeasurement {
  printerId: string;
  /** When the bed starts to heat for it. */
  from: Date;
  to: Date;
  forced: boolean;
}

/** A file that prints its plate several times, as far as a printer is with it. */
export interface ForecastLoop {
  /** Names the loop: its id for one under way, and a name of the forecast's own for a later one. */
  id: string;
  plateId: string;
  versionId: string;
  /** The pass the printer prints. */
  pass: number;
  /** How many passes may follow it; null for a file without an end. */
  passesLeft: number | null;
}

/** What the forecast plays: the snapshot, with every printer in auto and the plates on the printers. */
export interface ForecastInput extends DecideInput {
  /**
   * The printers whose plate a visit has not cleared yet, printing or done: when each plate is
   * ready for a person. A printer not here is ready now.
   */
  waiting: ReadonlyMap<string, Date>;
  /**
   * What else waits for a person at printers the forecast does not play: a spool to change, a
   * print to look at, a check, the plate of a printer people start by hand. The visits take each
   * one along with the plates, once.
   */
  alsoReady?: ReadonlyArray<ReadyEntry & { locationId: string }>;
  /** The printers that start nothing until a visit has been to them; see `HeldPrinter`. */
  held?: ReadonlyMap<string, HeldPrinter>;
  /** Printers busy until a moment without needing a person, such as a bed measurement that runs. */
  busyUntil?: ReadonlyMap<string, Date>;
  /**
   * The files the scheduler started that may print their plate once more (repeated G-code design
   * 5.6), by printer. The pass under way ends at the printer's `busyUntil`.
   */
  loops?: ReadonlyMap<string, ForecastLoop>;
  /** Printers busy with no end known: they start nothing in the whole forecast. */
  endUnknown?: ReadonlySet<string>;
  /**
   * When each printer's controlled bed measurements fall due (bed level 6.1, 6.5): the player
   * puts a due or forced one in front of a plate, or runs it on a printer with nothing to print,
   * and the next one falls due an interval later. A printer not here measures only as its own
   * `measurement` says, and only at the forecast's first look.
   */
  measurements?: ReadonlyMap<string, MeasurementSchedule>;
  /** When the last visit was at each location; a location not here has none known. */
  lastVisitAt?: ReadonlyMap<string, Date>;
  /** The forecast stops starting plates after this moment. */
  until: Date;
  /**
   * The visits a location plans at `now` for the plates waiting there, as the farm plans them
   * (scheduler spec 4.3 to 4.8): grouped within the visit tolerance, the interval between them
   * kept, each printer cleared in the walk. Null when the location plans none because no presence
   * is known there; its plates are then cleared when they are ready.
   */
  visits(
    locationId: string,
    ready: ReadyEntry[],
    now: Date,
    lastVisitAt: Date | null,
  ): SchedulerVisit[] | null;
  /** When today's presence ends at a location, seen from `at` (spec 6.3a). */
  presenceEndAt(locationId: string, at: Date): Date | null;
  /**
   * What outside schedulers answered for imagined situations, by situation key (spec 11.6i). A
   * queue on an outside scheduler takes its answer for a situation, and the list order without.
   */
  answers?: ReadonlyMap<string, OutsideAnswer>;
  /** Situations of outside schedulers are noted until this moment; none when left out. */
  imagineUntil?: Date;
}

/**
 * A moment of the forecast where a printer reached a queue of an outside scheduler (spec 11.6i):
 * what that scheduler would pick, asked as if it were real. `input` holds the printer alone, with
 * the queues it was handed as the forecast has played them so far.
 */
export interface Situation {
  /** Names the printer, the moment, the queues and what their rows still need. */
  key: string;
  schedulerId: string;
  at: Date;
  printerId: string;
  queueIds: string[];
  input: DecideInput;
}

/** The key of a situation: an earlier answer that changed what the rows need changes the key. */
export function situationKey(printer: DecidePrinter, input: DecideInput, left: RowLeft): string {
  const rows = printer.queueIds.flatMap((queueId) =>
    (input.queues.get(queueId)?.rows ?? []).map((row) => [row.id, leftOf(row, left)]),
  );
  return JSON.stringify([printer.id, input.now.toISOString(), printer.queueIds, rows]);
}

/** The key of a planned start, for the starts taken in list order. */
export function startKey(start: Pick<PlannedStart, 'printerId' | 'printAt'>): string {
  return `${start.printerId}@${start.printAt.toISOString()}`;
}

/** A visit the forecast plays: when the person is called and the printers it clears. */
export interface PlayedVisit {
  locationId: string;
  at: Date;
  printerIds: string[];
  /** The visit as it was planned when played, with its walk. */
  visit: SchedulerVisit;
}

/** A start the forecast expects. */
export interface PlannedStart {
  printerId: string;
  queueId: string;
  rowId: string;
  plateId: string;
  printAt: Date;
  endsAt: Date;
  readyAt: Date;
  /**
   * When a visit clears the plate and the printer is free again; null when no visit is known. The
   * end of the print when nobody has to: the file goes on, or its code takes the parts off.
   */
  clearedAt: Date | null;
  /** The loop whose pass it is; null for a file that prints its plate once. */
  loop: { id: string; pass: number } | null;
}

/** A queue's end as the forecast sees it (spec 14.1a). */
export interface QueueEnd {
  /** When its last plate ends; null when it is not done within the forecast, or has nothing to do. */
  at: Date | null;
  plates: number;
  /** The printing its plates take, in seconds. */
  printS: number;
}

/**
 * Rows with what the forecast gave out counted as printing: `taken` holds it by row id and, under
 * `orderKey`, by order, so a plate given to one row from an order lowers what every row from the
 * order still needs (shared order counter spec 9.2).
 */
function withTaken(queue: Queue, taken: Map<string, Record<string, number>>): Queue {
  return {
    ...queue,
    rows: queue.rows.map((row): QueueRow => {
      const more = taken.get(row.id);
      const byOrder = row.orderId === null ? undefined : taken.get(orderKey(row.orderId));
      if (more === undefined && byOrder === undefined) return row;
      const progress = Object.fromEntries(
        Object.entries(row.progress).map(([partId, part]) => {
          const extra = more?.[partId] ?? 0;
          const printing = part.printing + extra;
          if (part.order === undefined) {
            return [partId, { ...part, printing, left: Math.max(0, part.left - extra) }];
          }
          const orderExtra = byOrder?.[partId] ?? 0;
          const order = {
            ...part.order,
            printing: part.order.printing + orderExtra,
            left: Math.max(0, part.order.left - orderExtra),
          };
          const capLeft =
            part.target === null ? order.left : Math.max(0, part.target - part.made - printing);
          return [partId, { ...part, printing, left: Math.min(order.left, capLeft), order }];
        }),
      );
      return { ...row, progress };
    }),
  };
}

function needsAnything(queue: Queue): boolean {
  return queue.rows.some(rowNeeds);
}

/** Whether a row still needs a part that nothing prints yet. */
function rowNeeds(row: QueueRow): boolean {
  return !row.done && Object.values(row.progress).some((part) => part.left > 0);
}

/**
 * Plays the player forward (spec 11.2): from event to event (a visit, a printer done in a visit's
 * walk, or ten minutes for printers that got nothing), it asks `decide` for the printers ready then,
 * counts the plates it gives out as printing in their rows, and keeps each printer busy until a
 * visit clears its plate. The visits are the location's own plan for the plates waiting there
 * (spec 11.2a): a visit is played when its time comes, and the plan is made again after every
 * change, so a plate started later can still join a visit. In each step the player sees the
 * visits planned then, as the running player does.
 */
export function playForward(input: ForecastInput): Forecast {
  const steps = forecastSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/** What playing the player forward gives. */
export interface Forecast {
  starts: PlannedStart[];
  queueEnds: Map<string, QueueEnd>;
  /**
   * When each row that needed parts at the start ends: the end of its last plate, or null when it
   * still needs parts when the forecast stops. A row that needed nothing at the start is not here.
   */
  rowEnds: Map<string, Date | null>;
  visits: PlayedVisit[];
  /**
   * What each printer takes next, as the player decided it in the forecast (spec 14.4): its first
   * planned start with the reasons; for a printer it starts nothing on, its first decision of
   * nothing. A printer the forecast never decided for is not here.
   */
  next: Map<string, Decision>;
  /** The situations the forecast noted for outside schedulers, in time order (spec 11.6i). */
  situations: Situation[];
  /** The starts taken in list order for an outside scheduler that gave no answer, by `startKey`. */
  listOrdered: Set<string>;
  /** The bed measurements the forecast expects, in time order. */
  measurements: PlannedMeasurement[];
}

/**
 * `playForward` one step at a time: it yields after every step of the forecast and returns the
 * forecast at the end, so a caller can let other work run between steps.
 */
export function* forecastSteps(input: ForecastInput): Generator<void, Forecast, void> {
  const waiting = new Map(input.waiting);
  const also = new Map((input.alsoReady ?? []).map((entry) => [entry.id, entry]));
  const held = new Map(input.held ?? []);
  /** Printers a print of unknown end keeps for the rest of the forecast. */
  const kept = new Set(input.endUnknown ?? []);
  const freeAt = new Map(input.busyUntil ?? []);
  const loops = new Map(input.loops ?? []);
  const schedules = new Map(input.measurements ?? []);
  const measurements: PlannedMeasurement[] = [];
  const coolingS = new Map(input.printers.map((printer) => [printer.id, printer.coolingS]));
  const lastVisit = new Map(input.lastVisitAt ?? []);
  const locationOf = new Map(input.printers.map((printer) => [printer.id, printer.locationId]));
  const lastStart = new Map<string, PlannedStart>();
  const taken = new Map<string, Record<string, number>>();
  const starts: PlannedStart[] = [];
  const firstDecisions = new Map<string, Decision>();
  const played: PlayedVisit[] = [];
  let queues = input.queues;
  let now = input.now;
  let first = true;
  const situations: Situation[] = [];
  const listOrdered = new Set<string>();
  /**
   * The player decides at once; an outside scheduler's queue takes the answer to its situation, or
   * the list order, one printer after another with what the one before took.
   */
  const pick: SchedulerPick = (schedulerId, narrowed) => {
    if (schedulerId === 'player') return { kind: 'now', decisions: decide(narrowed) };
    const left: RowLeft = new Map();
    const decisions: Decision[] = [];
    for (const printer of narrowed.printers) {
      const key = situationKey(printer, narrowed, left);
      const answer = input.answers?.get(key);
      const answered = answer === undefined ? null : answerOf(narrowed, printer, answer, left);
      let decision: Decision;
      if (answered?.ok === true) {
        decision = answered.decision;
      } else {
        if (
          answer === undefined &&
          input.imagineUntil !== undefined &&
          narrowed.now < input.imagineUntil
        ) {
          situations.push({
            key,
            schedulerId,
            at: narrowed.now,
            printerId: printer.id,
            queueIds: printer.queueIds,
            input: { ...narrowed, printers: [printer] },
          });
        }
        decision = listOrderFor(printer, narrowed, left);
        if (decision.kind === 'start') listOrdered.add(startKey(decision));
      }
      if (decision.kind === 'start') take(left, decision, narrowed);
      decisions.push(decision);
    }
    return { kind: 'now', decisions };
  };

  // A location's plan changes only when a plate starts or is cleared there, or a visit is played:
  // it is made again only then. Between those, a later look sees the same visits (none is due
  // before it, or it would have been played).
  const planned = new Map<string, SchedulerVisit[] | null>();
  const changed = (locationId: string | undefined) => {
    if (locationId !== undefined) planned.delete(locationId);
  };
  const plan = (locationId: string, at: Date): SchedulerVisit[] | null => {
    const known = planned.get(locationId);
    if (known !== undefined) return known;
    const made = makePlan(locationId, at);
    planned.set(locationId, made);
    return made;
  };
  const makePlan = (locationId: string, at: Date): SchedulerVisit[] | null => {
    const ready: ReadyEntry[] = [];
    for (const [printerId, readyAt] of waiting) {
      if (locationOf.get(printerId) === locationId)
        ready.push({ id: printerId, action: 'clear', readyAt });
    }
    for (const [printerId, { readyAt, action }] of held) {
      if (locationOf.get(printerId) === locationId) ready.push({ id: printerId, action, readyAt });
    }
    for (const { locationId: where, ...entry } of also.values()) {
      if (where === locationId) ready.push(entry);
    }
    return input.visits(locationId, ready, at, lastVisit.get(locationId) ?? null);
  };
  const clear = (printerId: string, doneAt: Date) => {
    if (also.delete(printerId)) return;
    const hold = held.get(printerId);
    if (hold !== undefined) {
      held.delete(printerId);
      changed(locationOf.get(printerId));
      if (hold.action === 'check') freeAt.set(printerId, doneAt);
      else if (hold.printsOnS === null) kept.add(printerId);
      else {
        const endsAt = doneAt.getTime() + hold.printsOnS * 1000;
        if (loops.has(printerId)) freeAt.set(printerId, new Date(endsAt));
        else waiting.set(printerId, new Date(endsAt + (coolingS.get(printerId) ?? 0) * 1000));
      }
      return;
    }
    freeAt.set(printerId, doneAt);
    waiting.delete(printerId);
    changed(locationOf.get(printerId));
    const start = lastStart.get(printerId);
    if (start !== undefined && start.clearedAt === null) start.clearedAt = doneAt;
  };
  /**
   * A loop ends with the pass that ends at `at`; true when a person has to clear its plate, so the
   * printer starts nothing yet.
   */
  const endsLoop = (printerId: string, loop: ForecastLoop, at: Date): boolean => {
    const plate = input.plates.get(loop.plateId);
    if (plate?.clearsItself === true) return false;
    const cooled = { coolingS: coolingS.get(printerId) ?? 0 };
    waiting.set(printerId, plateReadyAt(cooled, plate, at));
    changed(locationOf.get(printerId));
    const start = lastStart.get(printerId);
    if (start !== undefined) start.clearedAt = null;
    return true;
  };
  /** Plays the visits due by `at` and returns each location's plan after them. */
  const visitsDue = (at: Date): Map<string, SchedulerVisit[] | null> => {
    const plans = new Map<string, SchedulerVisit[] | null>();
    for (const locationId of input.locations.keys()) {
      let visits = plan(locationId, at);
      if (visits === null) {
        for (const [printerId, { readyAt }] of [...held]) {
          if (locationOf.get(printerId) === locationId && readyAt <= at) clear(printerId, readyAt);
        }
        for (const [printerId, readyAt] of [...waiting]) {
          if (locationOf.get(printerId) === locationId && readyAt <= at) clear(printerId, readyAt);
        }
      } else {
        for (let due = visits[0]; due !== undefined && due.at <= at; due = visits[0]) {
          for (const printer of due.printers) clear(printer.printerId, printer.doneAt);
          played.push({
            locationId,
            at: due.at,
            printerIds: due.printers.map((printer) => printer.printerId),
            visit: due,
          });
          lastVisit.set(locationId, due.at);
          changed(locationId);
          visits = plan(locationId, at) ?? [];
        }
      }
      plans.set(locationId, visits);
    }
    return plans;
  };

  while (now <= input.until && [...queues.values()].some(needsAnything)) {
    const time = now.getTime();
    const plans = visitsDue(now);
    const ready = input.printers
      .filter(
        (printer) =>
          !waiting.has(printer.id) &&
          !held.has(printer.id) &&
          !kept.has(printer.id) &&
          (freeAt.get(printer.id)?.getTime() ?? 0) <= time,
      )
      .map((printer): DecidePrinter => {
        const schedule = schedules.get(printer.id);
        const measurement =
          schedule === undefined
            ? first
              ? printer.measurement
              : null
            : measurementNeedAt(schedule, now);
        const known = loops.get(printer.id);
        const loop =
          known === undefined ? {} : { loop: { versionId: known.versionId, freeAt: now } };
        return first
          ? { ...printer, ...loop, measurement }
          : { ...printer, ...loop, block: null, measurement };
      });
    /** Notes a measurement on a printer and when its next one falls due. */
    const measured = (printerId: string, to: Date, forced: boolean) => {
      measurements.push({ printerId, from: now, to, forced });
      const schedule = schedules.get(printerId);
      if (schedule !== undefined) schedules.set(printerId, { ...schedule, lastDoneAt: now });
    };
    const locations = new Map<string, DecideLocation>();
    for (const [id, location] of input.locations) {
      const visits: PlannedVisitTime[] = (plans.get(id) ?? []).map((visit) => ({
        at: visit.at,
        opensAt: visit.opensAt,
        latestAt: visit.latestAt,
        printerIds: visit.printers.map((printer) => printer.printerId),
      }));
      locations.set(id, {
        ...location,
        presenceEnd: first ? location.presenceEnd : input.presenceEndAt(id, now),
        visits: first ? location.visits : visits,
      });
    }
    const { decisions } = farmDecide({ ...input, now, printers: ready, queues, locations }, pick);
    let idle = false;
    let started = false;
    // A loop whose plate a person clears ended here, so the printers look again at this moment.
    let ended = false;
    for (const decision of decisions) {
      if (firstDecisions.get(decision.printerId)?.kind !== 'start') {
        firstDecisions.set(decision.printerId, decision);
      }
      const loop = loops.get(decision.printerId);
      const goesOn =
        loop !== undefined &&
        decision.kind === 'start' &&
        decision.versionId === loop.versionId &&
        decision.measurementFirst === null;
      if (loop !== undefined && !goesOn) {
        loops.delete(decision.printerId);
        if (endsLoop(decision.printerId, loop, now)) {
          ended = true;
          continue;
        }
      }
      // Nobody knows when a person says that the filament suits: the printer looks again meanwhile.
      if (decision.kind === 'start' && !goesOn && waitsForFilament(decision)) {
        idle = true;
        continue;
      }
      if (decision.kind !== 'start') {
        idle = true;
        // A printer with nothing to print measures a due bed now (bed level 6.2), as the player does.
        const printer = ready.find((one) => one.id === decision.printerId);
        const need = printer?.measurement ?? null;
        if (printer !== undefined && need !== null && measuresIn(printer, need)) {
          const to = new Date(time + (need.heatUpS + need.expectedS) * 1000);
          measured(printer.id, to, need.forced);
          freeAt.set(printer.id, to);
        }
        continue;
      }
      if (decision.measurementFirst !== null) {
        measured(
          decision.printerId,
          decision.measurementFirst.endsAt,
          decision.measurementFirst.forced,
        );
      }
      started = true;
      const plate = input.plates.get(decision.plateId);
      const pass: ForecastLoop | null = goesOn
        ? {
            ...loop,
            pass: loop.pass + 1,
            passesLeft: loop.passesLeft === null ? null : loop.passesLeft - 1,
          }
        : plate?.repeat == null
          ? null
          : {
              id: startKey(decision),
              plateId: decision.plateId,
              versionId: decision.versionId,
              pass: 1,
              passesLeft: plate.repeat.passes === null ? null : plate.repeat.passes - 1,
            };
      const mayGoOn = pass !== null && pass.passesLeft !== 0;
      if (mayGoOn) loops.set(decision.printerId, pass);
      else loops.delete(decision.printerId);
      const clearsItself = mayGoOn || plate?.clearsItself === true;
      if (clearsItself) freeAt.set(decision.printerId, decision.endsAt);
      else waiting.set(decision.printerId, decision.readyAt);
      changed(locationOf.get(decision.printerId));
      const yields = plate?.yields ?? {};
      const row = { ...(taken.get(decision.rowId) ?? {}) };
      for (const [partId, count] of Object.entries(yields))
        row[partId] = (row[partId] ?? 0) + count;
      taken.set(decision.rowId, row);
      const orderId = input.queues
        .get(decision.queueId)
        ?.rows.find((one) => one.id === decision.rowId)?.orderId;
      if (orderId != null) {
        const order = { ...(taken.get(orderKey(orderId)) ?? {}) };
        for (const [partId, count] of Object.entries(yields))
          order[partId] = (order[partId] ?? 0) + count;
        taken.set(orderKey(orderId), order);
      }
      const start: PlannedStart = {
        printerId: decision.printerId,
        queueId: decision.queueId,
        rowId: decision.rowId,
        plateId: decision.plateId,
        printAt: decision.printAt,
        endsAt: decision.endsAt,
        readyAt: decision.readyAt,
        clearedAt: clearsItself ? decision.endsAt : null,
        loop: pass === null ? null : { id: pass.id, pass: pass.pass },
      };
      starts.push(start);
      lastStart.set(decision.printerId, start);
    }
    // A printer left out of the decisions (a block's lead not begun) also waits for the next look.
    if (decisions.length < ready.length) idle = true;
    // A loop no scheduler decided about ends too, since nobody starts its next pass.
    for (const printer of ready) {
      const loop = loops.get(printer.id);
      if (loop === undefined || decisions.some((one) => one.printerId === printer.id)) continue;
      loops.delete(printer.id);
      if (endsLoop(printer.id, loop, now)) ended = true;
    }
    queues = new Map([...input.queues].map(([id, queue]) => [id, withTaken(queue, taken)]));
    first = false;
    // The next event: the first visit planned now that the new plates wait too, a printer done in
    // a visit's walk, a plate ready where no visits are planned, or the next look. A start can bring
    // a waiting plate's visit forward to this very moment: the next step then comes at the same
    // time and plays it, since only later events would skip it, or stop the forecast when there
    // are none. Only a start does this, and the queues run out of plates, so time moves on.
    let visitNow = false;
    const events: number[] = [];
    for (const locationId of input.locations.keys()) {
      const visits = plan(locationId, now);
      if (visits === null) {
        for (const [printerId, readyAt] of waiting) {
          if (locationOf.get(printerId) === locationId) events.push(readyAt.getTime());
        }
        for (const [printerId, { readyAt }] of held) {
          if (locationOf.get(printerId) === locationId) events.push(readyAt.getTime());
        }
      } else if (visits[0] !== undefined) {
        events.push(visits[0].at.getTime());
        if (started && visits[0].at.getTime() <= time) visitNow = true;
      }
    }
    for (const at of freeAt.values()) events.push(at.getTime());
    if (idle) events.push(time + FORECAST_STEP_S * 1000);
    const next = visitNow || ended ? time : Math.min(...events.filter((at) => at > time));
    if (!Number.isFinite(next)) break;
    now = new Date(next);
    yield;
  }
  // Nothing is left to print, so the loops under way end with their pass.
  if (now <= input.until) {
    for (const [printerId, loop] of loops) {
      endsLoop(printerId, loop, freeAt.get(printerId) ?? now);
    }
  }
  // Plates still waiting when the forecast stops are cleared by the visits planned then.
  for (const locationId of input.locations.keys()) {
    for (const visit of plan(locationId, now) ?? []) {
      for (const printer of visit.printers) clear(printer.printerId, printer.doneAt);
      played.push({
        locationId,
        at: visit.at,
        printerIds: visit.printers.map((printer) => printer.printerId),
        visit,
      });
    }
  }
  const queueEnds = new Map<string, QueueEnd>();
  for (const [id, queue] of queues) {
    const own = starts.filter((start) => start.queueId === id);
    const done = !needsAnything(queue);
    const last = Math.max(...own.map((start) => start.endsAt.getTime()));
    queueEnds.set(id, {
      at: done && own.length > 0 ? new Date(last) : null,
      plates: own.length,
      printS: own.reduce(
        (sum, start) => sum + (start.endsAt.getTime() - start.printAt.getTime()) / 1000,
        0,
      ),
    });
  }
  const rowEnds = new Map<string, Date | null>();
  for (const [id, queue] of input.queues) {
    const played = new Map((queues.get(id)?.rows ?? []).map((row) => [row.id, row]));
    for (const row of queue.rows) {
      if (!rowNeeds(row)) continue;
      const last = Math.max(
        ...starts.filter((start) => start.rowId === row.id).map((start) => start.endsAt.getTime()),
      );
      const still = played.get(row.id);
      rowEnds.set(
        row.id,
        (still === undefined || !rowNeeds(still)) && Number.isFinite(last) ? new Date(last) : null,
      );
    }
  }
  measurements.sort((a, b) => a.from.getTime() - b.from.getTime());
  return {
    starts,
    queueEnds,
    rowEnds,
    visits: played,
    next: firstDecisions,
    situations,
    listOrdered,
    measurements,
  };
}

/** Whether a printer runs a bed measurement it needs while it has nothing to print. */
function measuresIn(printer: DecidePrinter, need: MeasurementNeed): boolean {
  if (!need.due && !need.forced) return false;
  return printer.block === null || printer.block.measurementsAllowed;
}
