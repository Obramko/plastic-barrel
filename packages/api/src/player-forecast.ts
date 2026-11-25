import { createHash } from 'node:crypto';
import {
  addDays,
  type Forecast,
  type ForecastInput,
  forecastSteps,
  localDate,
  localToInstant,
  type Presence,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueEnd,
  visitsFor,
  windowsOf,
} from '@plastic-barrel/core';
import type { ForecastRunner } from './forecast-runner.ts';
import type { PlayerSnapshot } from './player-input.ts';

/** How far ahead the queue ends are played (as the rough end of stage 4 looked). */
export const FORECAST_AHEAD_MS = 28 * 86_400_000;

/** What a location's forecast plays, besides the snapshot. */
export interface LocationPlayOptions {
  /** Rows in place of the stored queues of the same ids, so a preview plays rows not stored yet. */
  queues?: readonly Queue[];
  until: Date;
  /**
   * Who is at the location over the whole forecast; the snapshot's presence reaches only two
   * days ahead, which would leave every plate after it uncleared.
   */
  presence?: readonly Presence[];
  /** Plays the visits with this tolerance instead of the farm's and people's own (a preview). */
  toleranceS?: number;
}

const EMPTY = (queues: readonly Queue[]): Forecast => ({
  starts: [],
  queueEnds: new Map(queues.map((queue) => [queue.id, { at: null, plates: 0, printS: 0 }])),
  visits: [],
  next: new Map(),
});

/**
 * The player played forward on the farm as it is now (scheduler rethink spec 11.2), for the
 * printers of one location, until `until`. `queues` replaces the snapshot's queues of the same ids,
 * so a preview can play rows that are not stored yet. Plates are cleared by the visits the farm
 * plans for them (spec 11.2a): grouped within the visit tolerance, the interval between visits
 * kept. At a location with no presence known, a plate is cleared when it is ready.
 */
export function locationPlay(
  snapshot: PlayerSnapshot,
  locationId: string,
  options: LocationPlayOptions,
): Forecast {
  const played = locationInput(snapshot, locationId, options);
  return played === null ? EMPTY(options.queues ?? []) : playForward(played.input);
}

/**
 * `locationPlay` without holding up the server: the forecast runs on `runner` in slices, and one
 * with the same inputs, computing or finished, is reused.
 */
export function playLocation(
  runner: ForecastRunner,
  snapshot: PlayerSnapshot,
  locationId: string,
  options: LocationPlayOptions,
): Promise<Forecast> {
  const played = locationInput(snapshot, locationId, options);
  if (played === null) return Promise.resolve(EMPTY(options.queues ?? []));
  return runner.run(played.key, () => forecastSteps(played.input));
}

/**
 * The forecast's input for one location, and a key that names everything the forecast reads: the
 * same key means the same forecast. Times count to the minute, so requests within a minute on an
 * unchanged farm share one forecast. Null when the location has nothing to play.
 */
function locationInput(
  snapshot: PlayerSnapshot,
  locationId: string,
  options: LocationPlayOptions,
): { input: ForecastInput; key: string } | null {
  const { input, auto, waiting, visitValues } = snapshot;
  const queues = options.queues ?? [];
  const location = input.locations.get(locationId);
  const printers = auto.filter((printer) => printer.locationId === locationId);
  const merged = new Map(input.queues);
  for (const queue of queues) merged.set(queue.id, queue);
  if (location === undefined || printers.length === 0) return null;
  const stretches: Presence[] =
    options.presence === undefined
      ? location.presence.map((window) => ({ locationId, userId: null, ...window }))
      : [...options.presence];
  const windows = windowsOf(stretches);
  const tolerance = options.toleranceS;
  const farmValues =
    tolerance === undefined
      ? visitValues.farmValues
      : { ...visitValues.farmValues, toleranceS: tolerance };
  const people =
    tolerance === undefined
      ? visitValues.people
      : Object.fromEntries(
          Object.entries(visitValues.people).map(([id, values]) => [
            id,
            { ...values, toleranceS: tolerance },
          ]),
        );
  const locations = new Map(input.locations);
  locations.set(locationId, {
    ...location,
    presence: windows,
    ...(tolerance === undefined ? {} : { toleranceS: tolerance }),
  });
  const lastVisitAt = visitValues.lastVisitAt[locationId];
  const played: ForecastInput = {
    ...input,
    locations,
    printers,
    queues: merged,
    waiting: new Map(
      printers.flatMap((printer) => {
        const at = waiting.get(printer.id);
        return at === undefined ? [] : [[printer.id, at] as const];
      }),
    ),
    lastVisitAt: new Map(
      lastVisitAt === null || lastVisitAt === undefined ? [] : [[locationId, lastVisitAt]],
    ),
    until: options.until,
    visits: (_id, ready, now, last) =>
      // A location with no presence known is planned as if someone were always there.
      windows.length === 0
        ? null
        : visitsFor({ presence: stretches, farmValues, people, ready, lastVisitAt: last, now }),
    presenceEndAt: (_id, at) => {
      const dayEnd = localToInstant(
        addDays(localDate(at, location.zone), 1),
        '00:00',
        location.zone,
      );
      return presenceEndOf(windows, at, dayEnd);
    },
  };
  const key = fingerprint({
    locationId,
    now: played.now,
    until: played.until,
    printers: printers.map(({ takes, spoolLasts, fits, ...facts }) => facts),
    queues: played.queues,
    plates: played.plates,
    orders: played.orders,
    location: played.locations.get(locationId),
    waiting: played.waiting,
    lastVisitAt: played.lastVisitAt,
    stretches,
    farmValues,
    people,
  });
  return { input: played, key };
}

/** A short digest of `value`, with times counted to the minute and maps as their entries. */
function fingerprint(value: unknown): string {
  const text = JSON.stringify(value, function (this: unknown, key: string, raw: unknown) {
    // JSON.stringify hands a Date over as its ISO text; the holder still has the Date itself.
    const own = (this as Record<string, unknown>)[key];
    if (own instanceof Date) return Math.floor(own.getTime() / 60_000);
    if (raw instanceof Map) return [...raw.entries()];
    return raw;
  });
  return createHash('sha256').update(text).digest('base64url');
}

/** Each queue's end from playing the player forward 28 days (spec 14.1a), for one location. */
export async function queueEnds(
  runner: ForecastRunner,
  snapshot: PlayerSnapshot,
  locationId: string,
  queues: readonly Queue[] = [],
  presence?: readonly Presence[],
): Promise<Map<string, QueueEnd>> {
  const until = new Date(snapshot.input.now.getTime() + FORECAST_AHEAD_MS);
  const played = await playLocation(runner, snapshot, locationId, {
    queues,
    until,
    ...(presence === undefined ? {} : { presence }),
  });
  return played.queueEnds;
}
