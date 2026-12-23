import {
  type PauseCause,
  type Presence,
  type PrinterLogEvent,
  type PrinterView,
  type RunOutcome,
  windowsOf,
} from '@plastic-barrel/core';
import type {
  FarmActionRepository,
  LocationRepository,
  PastSpool,
  PrinterLogRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';

const MINUTE_MS = 60_000;

/** The longest range one request may ask for. */
export const HISTORY_MAX_DAYS = 31;

/**
 * How long after its end a range may still gain an entry: a pause and a time off the network are
 * written late.
 */
const LATE_MS = 60 * MINUTE_MS;

/** A confirmed check is recorded right after its entry in the log closes. */
const CONFIRMED_WITHIN_MS = MINUTE_MS;

/** Klipper runs again this soon after a person's restart: the same restart, seen by the farm. */
const SAME_RESTART_MS = 2 * MINUTE_MS;

const PERSON_RESTARTS: readonly PrinterLogEvent[] = [
  'klipper_restart',
  'firmware_restart',
  'restart_after_print',
];

export interface LocationHistoryDeps {
  clock: { now(): Date };
  locations: Pick<LocationRepository, 'get'>;
  farm: { views(): PrinterView[] };
  runs: Pick<PrintRunRepository, 'past' | 'oldestAt' | 'openRuns'>;
  printerLog: Pick<PrinterLogRepository, 'stretches' | 'events'>;
  farmActions: Pick<FarmActionRepository, 'clearsOf' | 'checksConfirmed'>;
  presenceAt(locationId: string, from: Date, until: Date): Promise<Presence[]>;
}

export interface HistoryRun {
  printerId: string;
  runId: string;
  plateName: string;
  rowId: string | null;
  startedAt: Date;
  printed: boolean;
  endedAt: Date;
  outcome: RunOutcome;
  reason: string | null;
  cancelledBy: string | null;
  slicedS: number | null;
  pauses: Array<{ from: Date; to: Date; cause: PauseCause | null }>;
  spoolChanges: Array<{ slot: number; at: Date; from: PastSpool | null; to: PastSpool }>;
  clearedAt: Date | null;
  clearedBy: string | null;
  waiting: boolean;
  parts: { good: number; total: number } | null;
  /** The pass of a file that repeats its plate; null for any other print. */
  loop: { id: string; pass: number } | null;
}

/** What happened on the printers of a location in a range of time (print history spec). */
export interface LocationHistory {
  from: Date;
  to: Date;
  oldestAt: Date | null;
  settled: boolean;
  runs: HistoryRun[];
  checks: Array<{
    printerId: string;
    from: Date;
    to: Date | null;
    reason: string | null;
    by: string | null;
  }>;
  offline: Array<{ printerId: string; from: Date; to: Date | null }>;
  restarts: Array<{ printerId: string; at: Date; by: string | null }>;
  presence: Array<{ from: Date; to: Date }>;
}

/**
 * The past of the printers that are at a location now, for the time from `from` to `to`: the runs
 * that ended, whole even when they reach outside it, and what kept the printers idle. The print
 * going on is not among them; the time bars have it. Null for a location the farm does not know.
 */
export async function locationHistory(
  deps: LocationHistoryDeps,
  locationId: string,
  from: Date,
  to: Date,
): Promise<LocationHistory | null> {
  if ((await deps.locations.get(locationId)) === null) return null;
  const now = deps.clock.now();
  const printerIds = deps.farm
    .views()
    .filter((view) => view.location.id === locationId)
    .map((view) => view.id);
  const here = new Set(printerIds);
  const [past, oldestAt, open, presence] = await Promise.all([
    deps.runs.past(printerIds, from, to),
    deps.runs.oldestAt(printerIds),
    deps.runs.openRuns(),
    deps.presenceAt(locationId, from, to),
  ]);
  // A run over the border comes whole, so what happened during it is read from its start to its end.
  const since = new Date(Math.min(from.getTime(), ...past.map((run) => run.startedAt.getTime())));
  const until = new Date(Math.max(to.getTime(), ...past.map((run) => run.endedAt.getTime())));
  const [stretches, events, clears, confirmed] = await Promise.all([
    deps.printerLog.stretches(printerIds, since, until),
    deps.printerLog.events(
      printerIds,
      [...PERSON_RESTARTS, 'klipper_restarted', 'print_cancelled'],
      new Date(since.getTime() - SAME_RESTART_MS),
      until,
    ),
    deps.farmActions.clearsOf(past.map((run) => run.id)),
    deps.farmActions.checksConfirmed(
      printerIds,
      since,
      new Date(until.getTime() + CONFIRMED_WITHIN_MS),
    ),
  ]);

  const ended = <T extends { to: Date | null }>(stretch: T) => stretch.to ?? now;
  const inRange = stretches.filter((stretch) => stretch.from < to && ended(stretch) >= from);
  const pauses = Map.groupBy(
    stretches.filter((stretch) => stretch.condition === 'paused'),
    (pause) => pause.printerId,
  );
  const cancels = events.filter((event) => event.condition === 'print_cancelled');
  const byPerson = events.filter((event) => PERSON_RESTARTS.includes(event.condition));
  const restarts = events.filter(
    (event) =>
      event.at >= from &&
      event.at < to &&
      (PERSON_RESTARTS.includes(event.condition) ||
        (event.condition === 'klipper_restarted' &&
          !byPerson.some(
            (one) =>
              one.printerId === event.printerId &&
              one.at <= event.at &&
              event.at.getTime() - one.at.getTime() <= SAME_RESTART_MS,
          ))),
  );

  const runs = past.map((run): HistoryRun => {
    const clear = clears.get(run.id);
    const cancel = cancels.findLast(
      (event) =>
        event.printerId === run.printerId &&
        event.at >= run.startedAt &&
        event.at.getTime() <= run.endedAt.getTime() + MINUTE_MS,
    );
    return {
      printerId: run.printerId,
      runId: run.id,
      plateName: run.plateName ?? run.path?.split('/').at(-1) ?? '',
      rowId: run.rowId,
      startedAt: run.startedAt,
      printed: run.printed,
      endedAt: run.endedAt,
      outcome: run.outcome,
      reason: run.reason,
      cancelledBy: run.outcome === 'cancelled' ? (cancel?.subject ?? null) : null,
      slicedS: run.slicedS,
      pauses: (pauses.get(run.printerId) ?? [])
        .filter((pause) => pause.from >= run.startedAt && pause.from < run.endedAt)
        .map((pause) => ({
          from: pause.from,
          to: pause.to ?? run.endedAt,
          cause: pause.subject === 'runout' || pause.subject === 'jam' ? pause.subject : null,
        })),
      spoolChanges: run.spoolChanges,
      clearedAt: clear?.at ?? run.settledAt,
      clearedBy: clear?.by ?? null,
      waiting: run.waiting,
      parts:
        run.counted && run.yielded > 0
          ? { good: run.yielded - run.rejected, total: run.yielded }
          : null,
      loop: run.loop,
    };
  });

  return {
    from,
    to,
    oldestAt,
    settled:
      to.getTime() + LATE_MS <= now.getTime() &&
      past.every((run) => run.settledAt !== null) &&
      inRange.every((stretch) => stretch.to !== null) &&
      !open.some((run) => run.printerId !== null && here.has(run.printerId) && run.createdAt < to),
    runs,
    checks: inRange
      .filter((stretch) => stretch.condition === 'needs_check')
      .map((check) => ({
        printerId: check.printerId,
        from: check.from,
        to: check.to,
        reason: check.subject,
        by:
          confirmed.find(
            (one) =>
              check.to !== null &&
              one.printerId === check.printerId &&
              Math.abs(one.at.getTime() - check.to.getTime()) <= CONFIRMED_WITHIN_MS,
          )?.by ?? null,
      })),
    offline: inRange
      .filter((stretch) => stretch.condition === 'offline')
      .map(({ printerId, from: lostAt, to: backAt }) => ({ printerId, from: lostAt, to: backAt })),
    restarts: restarts.map((event) => ({
      printerId: event.printerId,
      at: event.at,
      by: event.condition === 'klipper_restarted' ? null : event.subject,
    })),
    presence: windowsOf(presence).map((window) => ({ from: window.from, to: window.to })),
  };
}
