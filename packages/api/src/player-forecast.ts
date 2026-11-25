import {
  addDays,
  localDate,
  localToInstant,
  type PlannedStart,
  type PlayedVisit,
  type Presence,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueEnd,
  visitsFor,
  windowsOf,
} from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

/** How far ahead the queue ends are played (as the rough end of stage 4 looked). */
export const FORECAST_AHEAD_MS = 28 * 86_400_000;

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
  options: {
    queues?: readonly Queue[];
    until: Date;
    /**
     * Who is at the location over the whole forecast; the snapshot's presence reaches only two
     * days ahead, which would leave every plate after it uncleared.
     */
    presence?: readonly Presence[];
    /** Plays the visits with this tolerance instead of the farm's and people's own (a preview). */
    toleranceS?: number;
  },
): { starts: PlannedStart[]; queueEnds: Map<string, QueueEnd>; visits: PlayedVisit[] } {
  const { input, auto, waiting, visitValues } = snapshot;
  const queues = options.queues ?? [];
  const location = input.locations.get(locationId);
  const printers = auto.filter((printer) => printer.locationId === locationId);
  const merged = new Map(input.queues);
  for (const queue of queues) merged.set(queue.id, queue);
  if (location === undefined || printers.length === 0) {
    return {
      starts: [],
      queueEnds: new Map(queues.map((queue) => [queue.id, { at: null, plates: 0, printS: 0 }])),
      visits: [],
    };
  }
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
  return playForward({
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
  });
}

/** Each queue's end from playing the player forward 28 days (spec 14.1a), for one location. */
export function queueEnds(
  snapshot: PlayerSnapshot,
  locationId: string,
  queues: readonly Queue[] = [],
  presence?: readonly Presence[],
): Map<string, QueueEnd> {
  const until = new Date(snapshot.input.now.getTime() + FORECAST_AHEAD_MS);
  return locationPlay(snapshot, locationId, {
    queues,
    until,
    ...(presence === undefined ? {} : { presence }),
  }).queueEnds;
}
