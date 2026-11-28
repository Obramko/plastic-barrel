import type {
  Forecast,
  ForecastPrinter,
  ForecastVisit,
  PrinterMode,
  ReadyEntry,
  SchedulerInput,
} from '@plastic-barrel/core';
import type { ForecastRunner } from './forecast-runner.ts';
import { type LocationPlayOptions, locationPlay, playLocation } from './player-forecast.ts';
import { heldOf, type PlayerSnapshot } from './player-input.ts';

/** How far the visit forecast plays the player: the presence it reads reaches two days. */
export const VISITS_AHEAD_MS = 2 * 86_400_000;

/** What the visit forecast needs to show the queue player's starts. */
export interface VisitStartsDeps {
  /** The snapshot of the player's last run; null while auto starts are off. */
  snapshot(): PlayerSnapshot | null;
  /** Runs the forecast in slices and reuses one with the same inputs. */
  forecasts: ForecastRunner;
  /** A printer's mode: the player starts prints only on printers in auto. */
  mode(printerId: string): PrinterMode | null;
}

type LocationVisits = { locationId: string; visits: ForecastVisit[] };

/**
 * The visits of each location with what the queue player will start (scheduler rethink spec 11.2,
 * 14.4a): the player's forecast is played from the farm as it is now over the presence the visit
 * forecast reads, on the printers in auto. A printer that needs a check or whose print is paused
 * starts nothing before the visit that sees to it, and one that measures its bed nothing before
 * the measurement ends. What waits at other printers (the plate of a printer in manual, say)
 * rides along in the same visits. Each plate a visit clears names the plate the printer takes after it.
 * A location keeps `base`, its visits without starts, while auto starts are off or the player
 * plays no printer there.
 *
 * The decisions are made on the snapshot of the player's last run (at most a minute old) with the
 * printers' state of now. Outside schedulers are not asked: their queues go in list order.
 */
export async function withPlayerStarts(
  deps: VisitStartsDeps,
  input: SchedulerInput,
  ready: Map<string, ReadyEntry[]>,
  base: LocationVisits[],
): Promise<LocationVisits[]> {
  const snapshot = deps.snapshot();
  if (snapshot === null) return base;
  return Promise.all(
    base.map(async (location) => {
      const play = playOf(deps, snapshot, input, ready, location);
      if (play === null) return location;
      const forecast = await playLocation(
        deps.forecasts,
        play.snapshot,
        location.locationId,
        play.options,
      );
      return { locationId: location.locationId, visits: visitsOf(forecast, snapshot) };
    }),
  );
}

/**
 * `withPlayerStarts` played at once, without the runner: for the shift-end question, which plays
 * the farm with a person staying longer and asks only every few minutes.
 */
export function withPlayerStartsNow(
  deps: Omit<VisitStartsDeps, 'forecasts'>,
  input: SchedulerInput,
  ready: Map<string, ReadyEntry[]>,
  base: LocationVisits[],
): LocationVisits[] {
  const snapshot = deps.snapshot();
  if (snapshot === null) return base;
  return base.map((location) => {
    const play = playOf(deps, snapshot, input, ready, location);
    if (play === null) return location;
    const forecast = locationPlay(play.snapshot, location.locationId, play.options);
    return { locationId: location.locationId, visits: visitsOf(forecast, snapshot) };
  });
}

/** What the player's forecast of one location plays; null when it plays no printer there. */
function playOf(
  deps: Pick<VisitStartsDeps, 'mode'>,
  snapshot: PlayerSnapshot,
  input: SchedulerInput,
  ready: Map<string, ReadyEntry[]>,
  { locationId, visits: planned }: LocationVisits,
): { snapshot: PlayerSnapshot; options: LocationPlayOptions } | null {
  const where = snapshot.input.locations.get(locationId);
  if (where === undefined) return null;
  const entries = ready.get(locationId) ?? [];
  const clears = new Map(
    entries.flatMap((entry) => (entry.action === 'clear' ? [[entry.id, entry.readyAt]] : [])),
  );
  const free = new Set(
    input.printers.flatMap((printer) => (printer.state.kind === 'ready' ? [printer.id] : [])),
  );
  const { held, busyUntil } = heldOf(input.printers, input.now);
  const played = snapshot.auto.filter(
    (printer) =>
      printer.locationId === locationId &&
      deps.mode(printer.id) === 'auto' &&
      (free.has(printer.id) ||
        clears.has(printer.id) ||
        held.has(printer.id) ||
        busyUntil.has(printer.id)),
  );
  if (played.length === 0) return null;
  const playedIds = new Set(played.map((printer) => printer.id));
  const now = input.now;
  const locations = new Map(snapshot.input.locations);
  locations.set(locationId, {
    ...where,
    visits: planned.map((visit) => ({
      at: visit.at,
      opensAt: visit.opensAt,
      latestAt: visit.latestAt,
      printerIds: visit.printers.map((printer) => printer.printerId),
    })),
  });
  return {
    snapshot: {
      ...snapshot,
      input: { ...snapshot.input, now, locations },
      auto: played,
      waiting: new Map([...clears].filter(([id]) => playedIds.has(id))),
      held: new Map([...held].filter(([id]) => playedIds.has(id))),
      busyUntil: new Map([...busyUntil].filter(([id]) => playedIds.has(id))),
      visitValues: {
        farmValues: input.farmValues,
        people: input.people,
        lastVisitAt: input.lastVisitAt,
      },
    },
    options: {
      until: new Date(now.getTime() + VISITS_AHEAD_MS),
      presence: input.presence.filter((stretch) => stretch.locationId === locationId),
      alsoReady: entries
        .filter((entry) => !playedIds.has(entry.id))
        .map((entry) => ({ ...entry, locationId })),
    },
  };
}

/** The played visits as the visit forecast gives them, each cleared plate with the one after. */
function visitsOf(forecast: Forecast, snapshot: PlayerSnapshot): ForecastVisit[] {
  return forecast.visits.map(({ visit }) => ({
    ...visit,
    printers: visit.printers.map(
      (printer): ForecastPrinter => ({
        ...printer,
        likelyNext: printer.action === 'clear' ? nextAfter(forecast, snapshot, printer) : null,
      }),
    ),
  }));
}

/** The plate the forecast starts on a printer after a visit is done with it; null for none. */
function nextAfter(
  forecast: Forecast,
  snapshot: PlayerSnapshot,
  cleared: { printerId: string; doneAt: Date },
): ForecastPrinter['likelyNext'] {
  const next = forecast.starts
    .filter((start) => start.printerId === cleared.printerId && start.printAt >= cleared.doneAt)
    .sort((a, b) => a.printAt.getTime() - b.printAt.getTime())[0];
  if (next === undefined) return null;
  const row = snapshot.input.queues.get(next.queueId)?.rows.find((one) => one.id === next.rowId);
  return { plateId: next.plateId, orderId: row?.orderId ?? null, endsAt: next.endsAt };
}
