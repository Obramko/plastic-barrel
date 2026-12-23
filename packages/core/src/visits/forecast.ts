import type { SchedulerInput } from '../scheduler/model.ts';
import type { RunoutAdvice } from '../spools.ts';
import { runoutAdvice } from '../spools.ts';
import { afterClearingHold, leftOutByBlock, type ReadyEntry, type VisitOptions } from '../visit.ts';
import type { SchedulerVisit, WalkKind } from './model.ts';
import { clearedAt, pauseAction, visitsFor } from './visits.ts';

/** What a person does at one printer on a visit, and when it is done (scheduler spec 4.13). */
export interface ForecastPrinter {
  printerId: string;
  readyAt: Date;
  action: WalkKind;
  /** When the person finishes this action in the visit's walk. */
  doneAt: Date;
  /**
   * The plate the printer takes after this visit, as the queue player's forecast starts it; null
   * when nothing follows or no forecast of starts was played. `orderId` is null for a row of no
   * order.
   */
  likelyNext: { plateId: string; orderId: string | null; endsAt: Date } | null;
}

export interface ForecastVisit extends Omit<SchedulerVisit, 'printers'> {
  printers: ForecastPrinter[];
}

/** The planned visits of every location with what each one finds, as of `computedAt` (spec 2.3). */
export interface VisitForecast {
  locations: Array<{ locationId: string; visits: ForecastVisit[] }>;
  /** Runout advice by printer id. */
  advice: Record<string, RunoutAdvice>;
  computedAt: Date;
}

/**
 * The ready times of every printer (scheduler spec 4.3, 4.13): printing printers are cleared once
 * their plate ends and cools; a paused printer needs a person now (`endsAt` reads as the end if it
 * resumed now, H13), to change its spool when it waits for one and to look at it otherwise; a plate
 * or a check that waits needs a person since `readyAt`. Printers that measure or sit out are left, and so is a busy printer
 * whose end is unknown or whose plate clears itself, and a printer a print block leaves out, as in
 * the next visit (spec 5.12).
 */
export function visitReadyOf(
  input: SchedulerInput,
  options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): Map<string, ReadyEntry[]> {
  const byLocation = new Map<string, ReadyEntry[]>();
  const add = (locationId: string, entry: ReadyEntry) => {
    const list = byLocation.get(locationId) ?? [];
    list.push(entry);
    byLocation.set(locationId, list);
  };
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind === 'busy' && state.paused) {
      add(printer.locationId, { id: printer.id, action: pauseAction(state), readyAt: input.now });
      continue;
    }
    if (leftOutByBlock(printer.id, input.now, options)) continue;
    if (state.kind === 'busy') {
      if (state.clearsItself === true || Number.isNaN(state.endsAt.getTime())) continue;
      add(printer.locationId, {
        id: printer.id,
        action: 'clear',
        readyAt: new Date(state.endsAt.getTime() + printer.coolingS * 1000),
      });
    } else if (state.kind === 'unavailable') {
      if (state.readyAt === undefined) continue;
      add(printer.locationId, {
        id: printer.id,
        action: state.reason === 'needs_check' ? 'check' : 'clear',
        readyAt: state.readyAt,
      });
    }
  }
  return byLocation;
}

/** The visits of one location for the given ready times. */
export function visitsAt(
  input: SchedulerInput,
  locationId: string,
  ready: ReadyEntry[],
): SchedulerVisit[] | null {
  return visitsFor({
    presence: input.presence.filter((stretch) => stretch.locationId === locationId),
    farmValues: input.farmValues,
    people: input.people,
    ready,
    lastVisitAt: input.lastVisitAt[locationId] ?? null,
    now: input.now,
  });
}

/**
 * The planned visits per location, each with the printers it will clear or change a spool on and
 * when the walk is done with them (scheduler spec 2.3, 4.13, 10.6). A visit exists only when
 * something is ready, and a location without presence has none. Finishes after the last known
 * window are not listed.
 */
export function visitForecast(
  input: SchedulerInput,
  options: {
    /**
     * When the spools of running prints run out, for the runout advice: the earliest moment of
     * each printer's runout estimate. A printer left out gets no advice, and so does a print
     * paused for its spool: the pause already asks for the change.
     */
    runouts?: ReadonlyArray<{ printerId: string; at: Date }>;
    /**
     * A clearing hold to plan the visits under, until its end or with `until` null without one:
     * no visit clears a plate before it ends (see `afterClearingHold`). Left out, the visits keep
     * their can-go times, as the visit plan shows them during a hold (spec 4.2.15).
     */
    clearingHold?: { until: Date | null } | null;
  } & Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'> = {},
): VisitForecast {
  const ready = visitReadyOf(input, options);
  const hold = options.clearingHold;
  if (hold !== undefined && hold !== null) {
    for (const [locationId, entries] of ready) {
      ready.set(locationId, afterClearingHold(entries, hold.until));
    }
  }
  const locationIds = [...new Set(input.printers.map((printer) => printer.locationId))];
  const locations = locationIds.map((locationId) => ({
    locationId,
    visits: (visitsAt(input, locationId, ready.get(locationId) ?? []) ?? []).map((visit) => ({
      ...visit,
      printers: visit.printers.map((printer) => ({ ...printer, likelyNext: null })),
    })),
  }));
  const advice: Record<string, RunoutAdvice> = {};
  for (const runout of options.runouts ?? []) {
    const printer = input.printers.find((candidate) => candidate.id === runout.printerId);
    if (printer === undefined || waitsForSpool(printer.state)) continue;
    const given = adviceFor(input, printer, runout.at, ready, printer.settings.runoutIdleMaxS);
    const { swapAt: _, ...rest } = given;
    advice[printer.id] = rest;
  }
  return { locations, advice, computedAt: input.now };
}

/** Whether a print is paused for a runout or a filament change (`pausedForSpool`). */
function waitsForSpool(state: SchedulerInput['printers'][number]['state']): boolean {
  return state.kind === 'busy' && state.paused && state.needsSpool === true;
}

/** How far the runout advice counts idle time when no visit follows a runout (R20). */
const ADVICE_HORIZON_MS = 48 * 3_600_000;

/**
 * The runout advice for one printer whose spool runs out at `runout`: the visit that would swap it
 * is played with the other printers' ready times. With no visit after the runout the idle has no
 * end the forecast sees, so it counts to the horizon.
 */
function adviceFor(
  input: SchedulerInput,
  printer: SchedulerInput['printers'][number],
  runout: Date | null,
  ready: Map<string, ReadyEntry[]>,
  maxIdleS: number,
): RunoutAdvice & { swapAt: Date | null } {
  const swap =
    runout === null
      ? null
      : clearedAt(
          printer.id,
          visitsAt(input, printer.locationId, [
            ...(ready.get(printer.locationId) ?? []).filter((entry) => entry.id !== printer.id),
            { id: printer.id, action: 'spool_change', readyAt: runout },
          ]),
          'spool_change',
        );
  const given = runoutAdvice({
    runoutAt: runout,
    swapAt: swap?.doneAt ?? null,
    now: input.now,
    maxIdleS,
  });
  const now = input.now.getTime();
  const idleS = Number.isFinite(given.idleS)
    ? given.idleS
    : runout === null
      ? 0
      : // A runout already past counts from now, as in runoutAdvice.
        Math.max(0, (now + ADVICE_HORIZON_MS - Math.max(runout.getTime(), now)) / 1000);
  return { ...given, idleS, swapAt: swap?.doneAt ?? null };
}

/**
 * Whether to use the spool up or change it before a start (scheduler spec 17.6, main design
 * 4.5.14): the advice for a spool that runs out at `runout` on the printer, with the visit that
 * would swap it (`swapAt`, null when no visit comes within the forecast). `runoutIdleMaxS` is the
 * longest pause allowed; without one the spool is always used up. Null for a printer the input
 * does not hold.
 */
export function runoutAdviceAt(
  input: SchedulerInput,
  printerId: string,
  runout: Date | null,
  options: { runoutIdleMaxS?: number } & Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): (RunoutAdvice & { swapAt: Date | null }) | null {
  const printer = input.printers.find((candidate) => candidate.id === printerId);
  if (printer === undefined) return null;
  const ready = visitReadyOf(input, options);
  return adviceFor(
    input,
    printer,
    runout,
    ready,
    options.runoutIdleMaxS ?? printer.settings.runoutIdleMaxS,
  );
}
