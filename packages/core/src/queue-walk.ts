import type { Queue } from './queues.ts';
import type { Span } from './visit.ts';

/** A plate as the walk sees it: what it fits and how long its printable version takes. */
export interface WalkPlate {
  id: string;
  profileId: string;
  requiredTags: string[];
  /** The current version: the one a person chose, else the newest that can print; null when none can. */
  versionId: string | null;
  /** Its print time in seconds; null when unknown, which never passes a condition. */
  printS: number | null;
}

/** Why the walk passed over a queue: nothing to print, nothing that fits, nothing that passes. */
export type PassedOverWhy = 'empty' | 'no_fit' | 'conditions';

/**
 * The order a printer walks queues in (spec 4.5): its own Manual, its location's Manual, its other
 * queues, its location's other queues; with "only its own queues" the location's are left out.
 */
export function walkOrder(own: Queue[], location: Queue[], ownOnly: boolean): Queue[] {
  const manual = (queue: Queue) => queue.preset === 'manual';
  const byPosition = (a: Queue, b: Queue) => a.position - b.position;
  const theirs = ownOnly ? [] : location;
  return [
    ...own.filter(manual),
    ...theirs.filter(manual),
    ...own.filter((queue) => !manual(queue)).sort(byPosition),
    ...theirs.filter((queue) => !manual(queue)).sort(byPosition),
  ];
}

/**
 * When today's presence ends (spec 6.3a): the end of the window that holds `now` or begins later
 * today, carried over gaps no longer than a break. Null when nobody is expected for the rest of
 * the day. `dayEnd` is the end of today at the location.
 */
export function presenceEndOf(
  windows: Span[],
  now: Date,
  dayEnd: Date,
  breakMaxS = BREAK_MAX_S,
): Date | null {
  const sorted = [...windows].sort((a, b) => a.from.getTime() - b.from.getTime());
  const first = sorted.find((w) => w.to > now && w.from < dayEnd);
  if (first === undefined) return null;
  let end = first.to;
  for (const window of sorted) {
    if (window.from <= end) {
      if (window.to > end) end = window.to;
      continue;
    }
    if (window.from.getTime() - end.getTime() > breakMaxS * 1000 || window.from >= dayEnd) break;
    end = window.to > end ? window.to : end;
  }
  return end;
}

/** The longest gap in presence that still counts as a break within the day: two hours. */
export const BREAK_MAX_S = 2 * 3600;
