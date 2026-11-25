import type { Queue, QueueRow } from '../queues.ts';
import type { ReadyEntry } from '../visit.ts';
import type { SchedulerVisit } from '../visits/model.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  Decision,
  PlannedVisitTime,
} from './model.ts';
import { decide } from './player.ts';

/**
 * How often the forecast looks again at a printer that got nothing, since time alone moves plates
 * into and out of the conditions: ten minutes of forecast time.
 */
export const FORECAST_STEP_S = 600;

/** What the forecast plays: the snapshot, with every printer in auto and the plates on the printers. */
export interface ForecastInput extends DecideInput {
  /**
   * The printers whose plate a visit has not cleared yet, printing or done: when each plate is
   * ready for a person. A printer not here is ready now.
   */
  waiting: ReadonlyMap<string, Date>;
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
}

/** A visit the forecast plays: when the person is called and the printers it clears. */
export interface PlayedVisit {
  locationId: string;
  at: Date;
  printerIds: string[];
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
  /** When a visit clears the plate and the printer is free again; null when no visit is known. */
  clearedAt: Date | null;
}

/** A queue's end as the forecast sees it (spec 14.1a). */
export interface QueueEnd {
  /** When its last plate ends; null when it is not done within the forecast, or has nothing to do. */
  at: Date | null;
  plates: number;
  /** The printing its plates take, in seconds. */
  printS: number;
}

/** Rows with what the forecast gave out counted as printing. */
function withTaken(queue: Queue, taken: Map<string, Record<string, number>>): Queue {
  return {
    ...queue,
    rows: queue.rows.map((row): QueueRow => {
      const more = taken.get(row.id);
      if (more === undefined) return row;
      const progress = Object.fromEntries(
        Object.entries(row.progress).map(([partId, part]) => {
          const extra = more[partId] ?? 0;
          return [
            partId,
            { ...part, printing: part.printing + extra, left: Math.max(0, part.left - extra) },
          ];
        }),
      );
      return { ...row, progress };
    }),
  };
}

function needsAnything(queue: Queue): boolean {
  return queue.rows.some(
    (row) => !row.done && Object.values(row.progress).some((part) => part.left > 0),
  );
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
  visits: PlayedVisit[];
  /**
   * What each printer takes next, as the player decided it in the forecast (spec 14.4): its first
   * planned start with the reasons; for a printer it starts nothing on, its first decision of
   * nothing. A printer the forecast never decided for is not here.
   */
  next: Map<string, Decision>;
}

/**
 * `playForward` one step at a time: it yields after every step of the forecast and returns the
 * forecast at the end, so a caller can let other work run between steps.
 */
export function* forecastSteps(input: ForecastInput): Generator<void, Forecast, void> {
  const waiting = new Map(input.waiting);
  const freeAt = new Map<string, Date>();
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
    return input.visits(locationId, ready, at, lastVisit.get(locationId) ?? null);
  };
  const clear = (printerId: string, doneAt: Date) => {
    freeAt.set(printerId, doneAt);
    waiting.delete(printerId);
    changed(locationOf.get(printerId));
    const start = lastStart.get(printerId);
    if (start !== undefined && start.clearedAt === null) start.clearedAt = doneAt;
  };
  /** Plays the visits due by `at` and returns each location's plan after them. */
  const visitsDue = (at: Date): Map<string, SchedulerVisit[] | null> => {
    const plans = new Map<string, SchedulerVisit[] | null>();
    for (const locationId of input.locations.keys()) {
      let visits = plan(locationId, at);
      if (visits === null) {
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
        (printer) => !waiting.has(printer.id) && (freeAt.get(printer.id)?.getTime() ?? 0) <= time,
      )
      .map(
        (printer): DecidePrinter =>
          first ? printer : { ...printer, block: null, measurement: null },
      );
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
    const decisions = decide({ ...input, now, printers: ready, queues, locations });
    let idle = false;
    for (const decision of decisions) {
      if (firstDecisions.get(decision.printerId)?.kind !== 'start') {
        firstDecisions.set(decision.printerId, decision);
      }
      if (decision.kind !== 'start') {
        idle = true;
        continue;
      }
      waiting.set(decision.printerId, decision.readyAt);
      changed(locationOf.get(decision.printerId));
      const yields = input.plates.get(decision.plateId)?.yields ?? {};
      const row = { ...(taken.get(decision.rowId) ?? {}) };
      for (const [partId, count] of Object.entries(yields))
        row[partId] = (row[partId] ?? 0) + count;
      taken.set(decision.rowId, row);
      const start: PlannedStart = {
        printerId: decision.printerId,
        queueId: decision.queueId,
        rowId: decision.rowId,
        plateId: decision.plateId,
        printAt: decision.printAt,
        endsAt: decision.endsAt,
        readyAt: decision.readyAt,
        clearedAt: null,
      };
      starts.push(start);
      lastStart.set(decision.printerId, start);
    }
    // A printer left out of the decisions (a block's lead not begun) also waits for the next look.
    if (decisions.length < ready.length) idle = true;
    queues = new Map([...input.queues].map(([id, queue]) => [id, withTaken(queue, taken)]));
    first = false;
    // The next event: the first visit planned now that the new plates wait too, a printer done in
    // a visit's walk, a plate ready where no visits are planned, or the next look.
    const events: number[] = [];
    for (const locationId of input.locations.keys()) {
      const visits = plan(locationId, now);
      if (visits === null) {
        for (const [printerId, readyAt] of waiting) {
          if (locationOf.get(printerId) === locationId) events.push(readyAt.getTime());
        }
      } else if (visits[0] !== undefined) events.push(visits[0].at.getTime());
    }
    for (const at of freeAt.values()) events.push(at.getTime());
    if (idle) events.push(time + FORECAST_STEP_S * 1000);
    const next = Math.min(...events.filter((at) => at > time));
    if (!Number.isFinite(next)) break;
    now = new Date(next);
    yield;
  }
  // Plates still waiting when the forecast stops are cleared by the visits planned then.
  for (const locationId of input.locations.keys()) {
    for (const visit of plan(locationId, now) ?? []) {
      for (const printer of visit.printers) clear(printer.printerId, printer.doneAt);
      played.push({
        locationId,
        at: visit.at,
        printerIds: visit.printers.map((printer) => printer.printerId),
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
  return { starts, queueEnds, visits: played, next: firstDecisions };
}
