/**
 * What a person adds by hand to replay a history: inputs of the scheduler the farm did not record
 * at the time, such as hassle levels before plates had them (scheduler spec section 17). The file
 * lives next to the data, outside the repository.
 */
import { readFileSync } from 'node:fs';
import type { Hassle, Presence, WeeklyStretch } from '@plastic-barrel/core';
import { localToInstant } from '@plastic-barrel/core';

export interface Marks {
  /**
   * Hassle levels by a regular expression on the plate's name; the first match wins over the
   * plate's own level.
   */
  hassle?: Array<{ match: string; level: Hassle }>;
  /**
   * Stretches in which everyone present counts as free, in the location's local time
   * ("2026-11-10T10:00"); on top of the free time people said they had.
   */
  free?: Array<{ from: string; to: string }>;
  /** Every order is a standing need with this stock target in kits for each part. */
  standingTargetKits?: number;
  /** Targets for orders whose name matches, which win over `standingTargetKits`. */
  standingTargets?: Array<{ match: string; kits: number }>;
  /** The limit of 17.6 for every printer, instead of the farm's value. */
  runoutIdleMaxMin?: number;
  /** False plans with the slicer's times only; by default the engine plans with history times (17.7). */
  historyTimes?: boolean;
  /** Weekly stretches added to every location's staffed hours. */
  extraHours?: WeeklyStretch[];
  /**
   * What a visit is worth in minutes of idle time (scheduler spec 18.2), for everyone, instead of
   * the farm's value; 0 replays with free visits, as the engine decided before section 18.
   */
  visitCostMin?: number;
}

export function readMarks(path: string | undefined): Marks {
  return path === undefined ? {} : (JSON.parse(readFileSync(path, 'utf8')) as Marks);
}

export function targetOf(marks: Marks, orderName: string): number | undefined {
  const own = marks.standingTargets?.find((entry) => new RegExp(entry.match).test(orderName));
  return own?.kits ?? marks.standingTargetKits;
}

export function hassleOf(marks: Marks, name: string): Hassle | undefined {
  return marks.hassle?.find((entry) => new RegExp(entry.match).test(name))?.level;
}

/** Presence cut at the marked free stretches, the parts inside one marked free. */
export function markFreeWindows(presence: Presence[], marks: Marks, zone: string): Presence[] {
  const windows = (marks.free ?? []).map((w) => {
    const [fromDate, fromTime] = w.from.split('T') as [string, string];
    const [toDate, toTime] = w.to.split('T') as [string, string];
    return {
      from: localToInstant(fromDate, fromTime, zone).getTime(),
      to: localToInstant(toDate, toTime, zone).getTime(),
    };
  });
  if (windows.length === 0) return presence;
  return presence.flatMap((stretch) => {
    const cuts = [
      stretch.from.getTime(),
      ...windows.flatMap((w) => [w.from, w.to]),
      stretch.to.getTime(),
    ]
      .filter((t) => t >= stretch.from.getTime() && t <= stretch.to.getTime())
      .sort((a, b) => a - b);
    const parts: Presence[] = [];
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const a = cuts[i] as number;
      const b = cuts[i + 1] as number;
      if (b <= a) continue;
      const free = windows.some((w) => w.from <= a && b <= w.to);
      parts.push({ ...stretch, from: new Date(a), to: new Date(b), ...(free ? { free } : {}) });
    }
    return parts;
  });
}
