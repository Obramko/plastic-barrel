import {
  addDays,
  type Clock,
  type Forecast,
  localDate,
  localToInstant,
  type PauseCause,
  type PlannedMeasurement,
  type PlannedStart,
  type Presence,
  type PrinterMode,
  type PrinterView,
  type PrintRun,
  type Queue,
  startKey,
  windowsOf,
  zoneOf,
} from '@plastic-barrel/core';
import type {
  LocationRepository,
  PlateRepository,
  PrinterLogRepository,
  PrintRunRepository,
  QueueRepository,
} from '@plastic-barrel/db';
import type { ForecastRunner } from './forecast-runner.ts';
import { type ImagineDeps, playLocation } from './player-forecast.ts';
import type { PlayerSnapshot } from './player-input.ts';
import type { PrintBlocks } from './print-blocks.ts';

/** How far the time bars reach: a month from the start of today (scheduler rethink spec 14.2). */
export const TIME_BARS_DAYS = 31;

export interface TimeBarsDeps {
  clock: Clock;
  /** Runs the forecast in slices and reuses one with the same inputs. */
  forecasts: ForecastRunner;
  snapshot(): Promise<PlayerSnapshot>;
  /** Who is at a location between two moments, person by person. */
  presenceAt(locationId: string, from: Date, until: Date): Promise<Presence[]>;
  /** The farm's time zone, for a location without its own. */
  farmZone(): Promise<string>;
  locations: Pick<LocationRepository, 'get'>;
  farm: { views(): PrinterView[] };
  runs: Pick<PrintRunRepository, 'since'>;
  /** The printers' pauses that ended, to draw inside their runs. */
  printerLog: Pick<PrinterLogRepository, 'pauses'>;
  plates: Pick<PlateRepository, 'list'>;
  queues: Pick<QueueRepository, 'list'>;
  blocks?: Pick<PrintBlocks, 'featureOn' | 'schedule'>;
  /** Outside schedulers asked about imagined situations (spec 11.6i). */
  imagine?: ImagineDeps;
}

export interface TimeBarsRun {
  printerId: string;
  runId: string;
  plateName: string;
  rowId: string | null;
  /** When it first printed: a resume after a pause does not move it. */
  startedAt: Date;
  /** Its pauses in time order, with their cause when the printer said it; the one going on has no end. */
  pauses: RunPause[];
  /** When it ended, or for a print going on when the printer expects to end; null when unknown. */
  endsAt: Date | null;
  ended: boolean;
  /** When a person cleared it; null while it waits or prints. */
  settledAt: Date | null;
  /**
   * When the visit forecast expects a person to clear it, as the forecast plays it: for the
   * printer's last run while it prints or waits; null for any other run or when no visit is known.
   */
  clearedAt: Date | null;
  /**
   * The pass of a file that repeats its plate, and while it prints how many passes come in all and
   * when the last one ends, as far as known; null for any other print.
   */
  loop: { id: string; pass: number; planned: number | null; endsAt: Date | null } | null;
}

export interface RunPause {
  from: Date;
  to: Date | null;
  cause: PauseCause | 'filament_change' | null;
}

/** What the time bars of a location draw (scheduler rethink spec 14.2). */
export interface TimeBars {
  now: Date;
  from: Date;
  until: Date;
  zone: string;
  printers: Array<{ id: string; name: string; mode: PrinterMode }>;
  /** `listOrder`: taken in list order for an outside scheduler that gave no answer (11.6i). */
  starts: Array<PlannedStart & { plateName: string; listOrder: boolean }>;
  /** True while auto starts are off: no scheduler runs, so the bars hold no forecast (11.6c). */
  off: boolean;
  /** The visits the forecast plays: those that clear the plates on the printers now and its own. */
  visits: Array<{ at: Date; printerIds: string[] }>;
  /** The bed measurements the forecast expects the player to run (spec 10.6), in time order. */
  measurements: PlannedMeasurement[];
  runs: TimeBarsRun[];
  presence: Array<{ from: Date; to: Date }>;
  blocks: Array<{ printerId: string; from: Date; to: Date | null }>;
  queues: Queue[];
}

/** When the time bars of a location in `zone` begin and end, seen at `now`. */
function reach(now: Date, zone: string): { from: Date; until: Date } {
  return {
    from: localToInstant(localDate(now, zone), '00:00', zone),
    until: localToInstant(addDays(localDate(now, zone), TIME_BARS_DAYS), '00:00', zone),
  };
}

/**
 * The forecast the time bars of a location play, for `snapshot`: the same inputs, so a forecast
 * the bars just played is reused from the runner. Null for a location the farm does not know.
 */
export async function locationForecast(
  deps: Pick<
    TimeBarsDeps,
    'clock' | 'forecasts' | 'presenceAt' | 'farmZone' | 'locations' | 'imagine'
  >,
  snapshot: PlayerSnapshot,
  locationId: string,
): Promise<Forecast | null> {
  const location = await deps.locations.get(locationId);
  if (location === null) return null;
  const now = deps.clock.now();
  const { until } = reach(now, zoneOf(location, await deps.farmZone()));
  const presence = await deps.presenceAt(locationId, now, until);
  return playLocation(deps.forecasts, snapshot, locationId, { until, presence }, deps.imagine);
}

function endOf(run: PrintRun): Date | null {
  return run.state === 'ended' ? (run.reachedAt.ended ?? null) : null;
}

/** When a run first printed: a resume does not move `printing` (migration 0143 fixed older runs). */
function startOf(run: PrintRun): Date {
  return run.reachedAt.printing ?? run.createdAt;
}

/**
 * The pauses inside a run: the ended ones the printer's log holds and the one going on, with the
 * cause the printer gives for it now.
 */
function pausesOf(
  run: PrintRun,
  logged: Array<{ printerId: string; from: Date; to: Date; cause: PauseCause | null }>,
  now: Date,
  causeNow: RunPause['cause'],
): RunPause[] {
  const from = startOf(run);
  const until = endOf(run) ?? now;
  const pauses: RunPause[] = logged
    .filter(
      (pause) => pause.printerId === run.printerId && pause.from >= from && pause.from < until,
    )
    .map((pause) => ({ from: pause.from, to: pause.to, cause: pause.cause }));
  const going = run.state === 'paused' ? run.reachedAt.paused : undefined;
  return going === undefined ? pauses : [...pauses, { from: going, to: null, cause: causeNow }];
}

/**
 * The time bars of a location: its printers in name order, the player played forward from now to
 * a month after the start of today, the runs since the start of today, the presence windows, the
 * print blocks, and the queues the forecast walks there with their rows. Null for a location the
 * farm does not know.
 */
export async function timeBars(
  deps: TimeBarsDeps,
  locationId: string,
  options: {
    /** Plays the visits with this tolerance instead of the one in force (a preview). */
    toleranceS?: number;
    /** Auto starts are off: no forecast is played (spec 11.6c). */
    off?: boolean;
  } = {},
): Promise<TimeBars | null> {
  const location = await deps.locations.get(locationId);
  if (location === null) return null;
  const now = deps.clock.now();
  const zone = zoneOf(location, await deps.farmZone());
  const { from, until } = reach(now, zone);
  const views = deps.farm
    .views()
    .filter((view) => view.location.id === locationId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const printerIds = views.map((view) => view.id);
  const [snapshot, presence, plates, runs, pauses, locationQueues, ownQueues] = await Promise.all([
    deps.snapshot(),
    deps.presenceAt(locationId, now, until),
    deps.plates.list(),
    deps.runs.since(printerIds, from),
    deps.printerLog.pauses(printerIds, from),
    deps.queues.list({ kind: 'location', id: locationId }),
    Promise.all(printerIds.map((id) => deps.queues.list({ kind: 'printer', id }))),
  ]);
  const plateNames = new Map(plates.map((plate) => [plate.id, plate.name]));
  const versionNames = new Map(
    plates.flatMap((plate) => plate.versions.map((version) => [version.id, plate.name] as const)),
  );
  const played =
    options.off === true
      ? { starts: [], visits: [], listOrdered: new Set<string>(), measurements: [] }
      : await playLocation(
          deps.forecasts,
          snapshot,
          locationId,
          {
            until,
            presence,
            ...(options.toleranceS === undefined ? {} : { toleranceS: options.toleranceS }),
          },
          deps.imagine,
        );
  // The visit that clears the plate on each printer now; one past the presence the snapshot knows
  // is only in the forecast played here.
  const clearedAt = new Map(snapshot.busy);
  for (const { visit } of played.visits) {
    for (const { printerId, action, doneAt } of visit.printers) {
      if (action !== 'clear' || !snapshot.waiting.has(printerId)) continue;
      if (!clearedAt.has(printerId)) clearedAt.set(printerId, doneAt);
    }
  }
  // The run of a pass ends with its pass, not with the whole print.
  const endsAt = new Map(
    views.map((view) => [view.id, view.passes == null ? view.endsAt : view.passes.endsAt]),
  );
  const causes = new Map(views.map((view) => [view.id, view.pauseCause]));
  const viewOf = new Map(views.map((view) => [view.id, view]));
  // The loops the forecast goes on with: their printers are free when the pass ends.
  const goesOn = new Set(played.starts.flatMap((start) => start.loop?.id ?? []));
  // The run a printer's next clear takes: its last one, while nobody has cleared it.
  const last = new Map<string, PrintRun>();
  for (const run of runs) {
    if (run.printerId === null) continue;
    const known = last.get(run.printerId);
    if (known === undefined || startOf(run) >= startOf(known)) last.set(run.printerId, run);
  }
  const blocksOn = deps.blocks?.featureOn() ?? false;
  return {
    now,
    from,
    until,
    zone,
    printers: views.map((view) => ({ id: view.id, name: view.name, mode: view.mode })),
    off: options.off === true,
    starts: played.starts.map((start) => ({
      ...start,
      plateName: plateNames.get(start.plateId) ?? '',
      listOrder: played.listOrdered.has(startKey(start)),
    })),
    visits: played.visits.map((visit) => ({ at: visit.at, printerIds: visit.printerIds })),
    measurements: played.measurements,
    runs: runs.flatMap((run): TimeBarsRun[] => {
      if (run.printerId === null) return [];
      const ended = endOf(run);
      const end = ended ?? endsAt.get(run.printerId) ?? null;
      const loop = loopOf(run, ended === null ? viewOf.get(run.printerId) : undefined);
      const free =
        ended !== null || loop === null
          ? undefined
          : goesOn.has(loop.id)
            ? end
            : viewOf.get(run.printerId)?.passes?.clearsItself === true
              ? loop.endsAt
              : undefined;
      return [
        {
          printerId: run.printerId,
          runId: run.id,
          plateName:
            (run.versionId === null ? undefined : versionNames.get(run.versionId)) ??
            run.path?.split('/').at(-1) ??
            '',
          rowId: run.rowId ?? null,
          startedAt: startOf(run),
          pauses: pausesOf(run, pauses, now, causes.get(run.printerId) ?? null),
          endsAt: end,
          ended: ended !== null,
          settledAt: run.settledAt,
          clearedAt:
            run.settledAt === null && last.get(run.printerId) === run
              ? free === undefined
                ? (clearedAt.get(run.printerId) ?? null)
                : free
              : null,
          loop,
        },
      ];
    }),
    presence: windowsOf(presence).map((window) => ({ from: window.from, to: window.to })),
    blocks:
      deps.blocks === undefined || !blocksOn
        ? []
        : printerIds.flatMap((printerId) =>
            (deps.blocks?.schedule.stretches(printerId, from, until) ?? []).map((stretch) => ({
              printerId,
              from: stretch.from,
              to: stretch.to,
            })),
          ),
    queues: [...locationQueues, ...ownQueues.flat()],
  };
}

/** The pass of a run, with what its printer's view says of the whole print while it goes on. */
function loopOf({ loop }: PrintRun, view: PrinterView | undefined): TimeBarsRun['loop'] {
  if (loop === undefined) return null;
  const passes = view?.passes ?? null;
  return {
    id: loop.id,
    pass: loop.pass,
    planned: passes?.planned ?? null,
    // The scheduler ends its own file with this pass unless the forecast goes on with it.
    endsAt: passes === null ? null : (view?.endsAt ?? (loop.auto ? passes.endsAt : null)),
  };
}
