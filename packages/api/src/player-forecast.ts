import {
  addDays,
  localDate,
  localToInstant,
  type PlannedStart,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueEnd,
  type Span,
} from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

/** How far ahead the queue ends are played (as the rough end of stage 4 looked). */
export const FORECAST_AHEAD_MS = 28 * 86_400_000;

/**
 * The player played forward on the farm as it is now (scheduler rethink spec 11.2), for the
 * printers of one location, until `until`. `queues` replaces the snapshot's queues of the same ids,
 * so a preview can play rows that are not stored yet. A plate is cleared when it is ready while
 * someone is there, else at the start of the next presence window; at a location with no presence
 * known, when it is ready.
 */
export function locationPlay(
  snapshot: PlayerSnapshot,
  locationId: string,
  options: {
    queues?: readonly Queue[];
    until: Date;
    /**
     * The presence windows at the location over the whole forecast; the snapshot's reach only two
     * days ahead, which would leave every plate after them uncleared.
     */
    presence?: readonly Span[];
  },
): { starts: PlannedStart[]; queueEnds: Map<string, QueueEnd> } {
  const { input, auto, busy } = snapshot;
  const queues = options.queues ?? [];
  const location = input.locations.get(locationId);
  const printers = auto.filter((printer) => printer.locationId === locationId);
  const merged = new Map(input.queues);
  for (const queue of queues) merged.set(queue.id, queue);
  if (location === undefined || printers.length === 0) {
    return {
      starts: [],
      queueEnds: new Map(queues.map((queue) => [queue.id, { at: null, plates: 0, printS: 0 }])),
    };
  }
  const windows = options.presence === undefined ? location.presence : [...options.presence];
  const locations = new Map(input.locations);
  locations.set(locationId, { ...location, presence: windows });
  return playForward({
    ...input,
    locations,
    printers,
    queues: merged,
    busy: new Map(
      printers.flatMap((printer) => {
        const at = busy.get(printer.id);
        return at === undefined ? [] : [[printer.id, at] as const];
      }),
    ),
    until: options.until,
    clearedAt: (_id, readyAt) => {
      // A location with no presence known is planned as if someone were always there.
      if (windows.length === 0) return readyAt;
      const time = readyAt.getTime();
      const window = windows.find((one) => one.to.getTime() >= time);
      if (window === undefined) return null;
      return window.from.getTime() > time ? window.from : readyAt;
    },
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
  presence?: readonly Span[],
): Map<string, QueueEnd> {
  const until = new Date(snapshot.input.now.getTime() + FORECAST_AHEAD_MS);
  return locationPlay(snapshot, locationId, {
    queues,
    until,
    ...(presence === undefined ? {} : { presence }),
  }).queueEnds;
}
