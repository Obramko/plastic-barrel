import { createHash } from 'node:crypto';
import {
  addDays,
  afterClearingHold,
  type Clock,
  type Forecast,
  type ForecastInput,
  forecastSteps,
  localDate,
  localToInstant,
  type OutsideAnswer,
  type Presence,
  playForward,
  presenceEndOf,
  type Queue,
  type Situation,
  visitsFor,
  windowsOf,
} from '@plastic-barrel/core';
import type { ForecastRunner } from './forecast-runner.ts';
import type { PlayerSnapshot } from './player-input.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far ahead outside schedulers are asked about imagined situations (spec 11.6i). */
export const IMAGINE_AHEAD_MS = 2 * 86_400_000;
/**
 * How many rounds of imagined situations one forecast asks at most (spec 11.6i). A printer's
 * forecast is a chain: the moment of its next situation is known only once the one before is
 * answered, so each round settles one more plate per printer. Ten seconds end the rounds first.
 */
export const IMAGINE_ROUNDS = 50;
/** How long one forecast waits for imagined situations in all (spec 11.6i). */
export const IMAGINE_MS = 10_000;

/** What a forecast asks outside schedulers through (spec 11.6i). */
export interface ImagineDeps {
  ask(
    schedulerId: string,
    situations: Situation[],
    snapshot: PlayerSnapshot,
    timeoutMs: number,
  ): Promise<Map<string, OutsideAnswer>>;
  /** The outside schedulers that answer imagined situations. */
  imagining(): Promise<ReadonlySet<string>>;
  clock: Clock;
}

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
  /** What else waits for a person at printers the forecast does not play; see `ForecastInput`. */
  alsoReady?: ForecastInput['alsoReady'];
}

const EMPTY = (queues: readonly Queue[]): Forecast => ({
  starts: [],
  queueEnds: new Map(queues.map((queue) => [queue.id, { at: null, plates: 0, printS: 0 }])),
  rowEnds: new Map(),
  visits: [],
  next: new Map(),
  situations: [],
  listOrdered: new Set(),
  measurements: [],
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
 * with the same inputs, computing or finished, is reused. With `imagine`, a queue on an outside
 * scheduler that answers imagined situations is played in rounds (spec 11.6i): the list order
 * first, then the scheduler's answers to the situations of the first two days, asked in one batch
 * per scheduler and played again, until no new situation comes up or ten seconds have passed.
 */
export async function playLocation(
  runner: ForecastRunner,
  snapshot: PlayerSnapshot,
  locationId: string,
  options: LocationPlayOptions,
  imagine?: ImagineDeps,
): Promise<Forecast> {
  const played = locationInput(snapshot, locationId, options);
  if (played === null) return EMPTY(options.queues ?? []);
  const outside = [...played.input.queues.values()].some((queue) => queue.schedulerId !== 'player');
  if (imagine === undefined || !outside) {
    return runner.run(played.key, () => forecastSteps(played.input));
  }
  const started = imagine.clock.now().getTime();
  const askers = await imagine.imagining();
  const answers = new Map<string, OutsideAnswer>();
  const imagineUntil = new Date(played.input.now.getTime() + IMAGINE_AHEAD_MS);
  for (let round = 0; ; round += 1) {
    const input = { ...played.input, answers: new Map(answers), imagineUntil };
    const key = `${played.key}|${fingerprint([...answers.keys()].sort())}`;
    const forecast = await runner.run(key, () => forecastSteps(input));
    const left = IMAGINE_MS - (imagine.clock.now().getTime() - started);
    const asks = forecast.situations.filter(
      (one) => askers.has(one.schedulerId) && !answers.has(one.key),
    );
    if (round >= IMAGINE_ROUNDS || left <= 0 || asks.length === 0) return forecast;
    const bySchedulers = new Map<string, Situation[]>();
    for (const one of asks) {
      bySchedulers.set(one.schedulerId, [...(bySchedulers.get(one.schedulerId) ?? []), one]);
    }
    const got = await Promise.all(
      [...bySchedulers].map(([schedulerId, situations]) =>
        imagine.ask(schedulerId, situations, snapshot, left),
      ),
    );
    let added = 0;
    for (const map of got) {
      for (const [key, answer] of map) {
        if (!answers.has(key)) added += 1;
        answers.set(key, answer);
      }
    }
    if (added === 0) return forecast;
  }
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
  const here = new Set(printers.map((printer) => printer.id));
  const own = <T>(map: ReadonlyMap<string, T> | undefined): Map<string, T> =>
    new Map([...(map ?? [])].filter(([id]) => here.has(id)));
  const held = own(snapshot.held);
  const hold = snapshot.clearingHold;
  const played: ForecastInput = {
    ...input,
    locations,
    printers,
    queues: merged,
    // A printer held for a person is planned with what the person does there, not as a plate.
    waiting: new Map([...own(waiting)].filter(([id]) => !held.has(id))),
    held,
    busyUntil: own(snapshot.busyUntil),
    loops: own(snapshot.loops),
    endUnknown: new Set([...(snapshot.endUnknown ?? [])].filter((id) => here.has(id))),
    measurements: own(snapshot.measurements),
    lastVisitAt: new Map(
      lastVisitAt === null || lastVisitAt === undefined ? [] : [[locationId, lastVisitAt]],
    ),
    until: options.until,
    ...(options.alsoReady === undefined ? {} : { alsoReady: options.alsoReady }),
    visits: (_id, ready, now, last) => {
      if (hold === undefined) {
        // A location with no presence known is planned as if someone were always there.
        return windows.length === 0
          ? null
          : visitsFor({ presence: stretches, farmValues, people, ready, lastVisitAt: last, now });
      }
      // A clearing hold keeps plates on their beds until it ends; with no presence known, someone
      // is there from now to the forecast's end, so the plates still wait for the hold.
      const presence: Presence[] =
        windows.length === 0
          ? [
              {
                locationId,
                userId: null,
                from: now,
                to: new Date(Math.max(now.getTime(), options.until.getTime()) + DAY_MS),
              },
            ]
          : stretches;
      const kept = afterClearingHold(ready, hold.until);
      return visitsFor({ presence, farmValues, people, ready: kept, lastVisitAt: last, now });
    },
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
    printers: printers.map(({ takes, misfits, runouts, fits, ...facts }) => facts),
    queues: played.queues,
    plates: played.plates,
    orders: played.orders,
    groupPick: played.groupPick,
    paused: played.paused,
    location: played.locations.get(locationId),
    waiting: played.waiting,
    held: played.held,
    busyUntil: played.busyUntil,
    loops: played.loops,
    endUnknown: [...(played.endUnknown ?? [])].sort(),
    measurements: played.measurements,
    lastVisitAt: played.lastVisitAt,
    stretches,
    farmValues,
    people,
    alsoReady: options.alsoReady,
    clearingHold: hold,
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
