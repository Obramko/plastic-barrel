import type { Queue, QueueRow } from '../queues.ts';
import type { DecideInput, DecideLocation, DecidePrinter, PlannedVisitTime } from './model.ts';
import { decide } from './player.ts';

/**
 * How often the forecast looks again at a printer that got nothing, since time alone moves plates
 * into and out of the conditions: ten minutes of forecast time.
 */
export const FORECAST_STEP_S = 600;

/** What the forecast plays: the snapshot, with every printer in auto and when the busy ones are free. */
export interface ForecastInput extends DecideInput {
  /** When each busy printer is cleared and ready again; a printer not here is ready now. */
  busy: ReadonlyMap<string, Date>;
  /** The forecast stops starting plates after this moment. */
  until: Date;
  /** When a visit takes a plate ready at `readyAt` at a location; null when no visit is known. */
  clearedAt(locationId: string, readyAt: Date): Date | null;
  /** When today's presence ends at a location, seen from `at` (spec 6.3a). */
  presenceEndAt(locationId: string, at: Date): Date | null;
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
 * Plays the player forward (spec 11.2): from event to event (a printer cleared, or ten minutes for
 * printers that got nothing), it asks `decide` for the printers ready then, counts the plates it
 * gives out as printing in their rows, and keeps each printer busy until a visit clears its plate.
 * Planned visits in each step are the clear times of the printers still busy.
 */
export function playForward(input: ForecastInput): {
  starts: PlannedStart[];
  queueEnds: Map<string, QueueEnd>;
} {
  const busy = new Map(input.busy);
  const taken = new Map<string, Record<string, number>>();
  const starts: PlannedStart[] = [];
  let queues = input.queues;
  let now = input.now;
  let first = true;
  while (now <= input.until && [...queues.values()].some(needsAnything)) {
    const time = now.getTime();
    const ready = input.printers
      .filter((printer) => (busy.get(printer.id)?.getTime() ?? 0) <= time)
      .map(
        (printer): DecidePrinter =>
          first ? printer : { ...printer, block: null, measurement: null },
      );
    const locations = new Map<string, DecideLocation>();
    for (const [id, location] of input.locations) {
      const visits: PlannedVisitTime[] = input.printers
        .filter((printer) => printer.locationId === id)
        .flatMap((printer) => {
          const clear = busy.get(printer.id);
          if (clear === undefined || clear.getTime() <= time) return [];
          return [
            {
              at: clear,
              opensAt: clear,
              latestAt: new Date(clear.getTime() + location.toleranceS * 1000),
              printerIds: [printer.id],
            },
          ];
        })
        .sort((a, b) => a.at.getTime() - b.at.getTime());
      locations.set(id, {
        ...location,
        presenceEnd: first ? location.presenceEnd : input.presenceEndAt(id, now),
        visits: first ? location.visits : visits,
      });
    }
    const decisions = decide({ ...input, now, printers: ready, queues, locations });
    let idle = false;
    for (const decision of decisions) {
      if (decision.kind !== 'start') {
        idle = true;
        continue;
      }
      const printer = input.printers.find((candidate) => candidate.id === decision.printerId);
      const clear =
        printer === undefined ? null : input.clearedAt(printer.locationId, decision.readyAt);
      busy.set(decision.printerId, clear ?? new Date(Number.POSITIVE_INFINITY));
      const yields = input.plates.get(decision.plateId)?.yields ?? {};
      const row = { ...(taken.get(decision.rowId) ?? {}) };
      for (const [partId, count] of Object.entries(yields))
        row[partId] = (row[partId] ?? 0) + count;
      taken.set(decision.rowId, row);
      starts.push({
        printerId: decision.printerId,
        queueId: decision.queueId,
        rowId: decision.rowId,
        plateId: decision.plateId,
        printAt: decision.printAt,
        endsAt: decision.endsAt,
        readyAt: decision.readyAt,
        clearedAt: clear,
      });
    }
    // A printer left out of the decisions (a block's lead not begun) also waits for the next look.
    if (decisions.length < ready.length) idle = true;
    queues = new Map([...input.queues].map(([id, queue]) => [id, withTaken(queue, taken)]));
    first = false;
    const nextClear = Math.min(
      ...[...busy.values()].map((at) => at.getTime()).filter((at) => at > time),
    );
    const next = Math.min(
      nextClear,
      idle ? time + FORECAST_STEP_S * 1000 : Number.POSITIVE_INFINITY,
    );
    if (!Number.isFinite(next)) break;
    now = new Date(next);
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
  return { starts, queueEnds };
}
