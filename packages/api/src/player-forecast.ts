import {
  addDays,
  localDate,
  localToInstant,
  playForward,
  presenceEndOf,
  type Queue,
  type QueueEnd,
} from '@plastic-barrel/core';
import type { PlayerSnapshot } from './player-input.ts';

/** How far ahead the queue ends are played (as the rough end of stage 4 looked). */
export const FORECAST_AHEAD_MS = 28 * 86_400_000;

/**
 * Each queue's end from playing the player forward on the farm as it is now (scheduler rethink spec
 * 11.2, 14.1a), for the printers of one location. `queues` replaces the snapshot's queues of the
 * same ids, so a preview can play rows that are not stored yet. A plate is cleared when it is ready
 * while someone is there, else at the start of the next presence window; at a location with no
 * presence known, when it is ready.
 */
export function queueEnds(
  snapshot: PlayerSnapshot,
  locationId: string,
  queues: readonly Queue[] = [],
): Map<string, QueueEnd> {
  const { input, auto, busy } = snapshot;
  const location = input.locations.get(locationId);
  const printers = auto.filter((printer) => printer.locationId === locationId);
  const merged = new Map(input.queues);
  for (const queue of queues) merged.set(queue.id, queue);
  if (location === undefined || printers.length === 0) {
    return new Map(queues.map((queue) => [queue.id, { at: null, plates: 0, printS: 0 }]));
  }
  const windows = location.presence;
  const result = playForward({
    ...input,
    printers,
    queues: merged,
    busy: new Map(
      printers.flatMap((printer) => {
        const at = busy.get(printer.id);
        return at === undefined ? [] : [[printer.id, at] as const];
      }),
    ),
    until: new Date(input.now.getTime() + FORECAST_AHEAD_MS),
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
  return result.queueEnds;
}
