import type { QueueShift } from './player/shift.ts';
import type { RunOutcome, RunState } from './printing/run.ts';
import type { ColourRule } from './production/colour-rules.ts';

/**
 * When a plate of a queue may end (scheduler rethink spec 6.3): `any` without a condition, `here`
 * while someone is at the location (before today's presence ends), `away` after it ends.
 */
export type QueueEnds = 'any' | 'here' | 'away';

/** A queue the farm made by itself (spec 4.3, 4.4); a queue a person adds has none. */
export type QueuePreset = 'manual' | 'day' | 'night' | 'rest';

/**
 * The colours a queue can take by name (time bars, owner 24 November): the chart colours of the
 * web app's tokens. A queue keeps the name, so the colour follows the tokens.
 */
export const QUEUE_PALETTE = [
  'series-1',
  'series-2',
  'series-3',
  'series-4',
  'series-5',
  'series-6',
  'series-7',
  'series-8',
] as const;

/** The colour of each preset queue the farm makes. */
export const PRESET_COLOURS: Record<QueuePreset, (typeof QUEUE_PALETTE)[number]> = {
  manual: 'series-3',
  day: 'series-1',
  night: 'series-4',
  rest: 'series-5',
};

const ANY_COLOUR = /^#[0-9a-f]{6}$/;

/** A queue's colour: a name from the palette, or any other colour as `#rrggbb` in lower case. */
export function isQueueColour(value: string): boolean {
  return (QUEUE_PALETTE as readonly string[]).includes(value) || ANY_COLOUR.test(value);
}

/**
 * The colour a new queue gets beside queues of the colours `used`: the first palette colour none
 * of them has, else the one fewest have, the first of those.
 */
export function nextQueueColour(used: readonly string[]): string {
  const count = (colour: string) => used.filter((other) => other === colour).length;
  let best: string = QUEUE_PALETTE[0];
  for (const colour of QUEUE_PALETTE) if (count(colour) < count(best)) best = colour;
  return best;
}

/** Whose queue it is: a location's or a printer's (spec 4.1). */
export interface QueueOwner {
  kind: 'location' | 'printer';
  id: string;
}

/**
 * What an order still needs of one part, the one counter every row from the order reads (shared
 * order counter spec 5.2): `needed` is its required count plus margin, `made` and `printing` come
 * from every run that carries the order, `left` is needed less both, never below 0.
 */
export interface OrderCounter {
  needed: number;
  made: number;
  printing: number;
  left: number;
}

/**
 * How many of a part a row has made and prints now, read from its runs (spec 8.2). On a row outside
 * orders `target` is its own count and `left` the target less made and printing, never below 0. On a
 * row from an order `target` is the cap, null for none; `made` and `printing` are the row's share,
 * `order` the order's counter, and `left` the smaller of the order's left and what the cap leaves
 * (shared order counter spec 5.4).
 */
export interface PartProgress {
  target: number | null;
  made: number;
  printing: number;
  left: number;
  order?: OrderCounter;
}

/** One thing to print in a queue (spec 5). */
export interface QueueRow {
  id: string;
  queueId: string;
  /** The order the row prints for; null for a row a person added by hand. */
  orderId: string | null;
  /** Rows with the same number have equal priority; 1 to n with no gaps, 1 first. */
  group: number;
  /** The order of the rows within the group. */
  position: number;
  /** The plates of the row, the preferred first. */
  plateIds: string[];
  /**
   * By part id: the target in parts on a row outside orders; the cap on a row from an order, null
   * for none (shared order counter spec 10.1).
   */
  targets: Record<string, number | null>;
  /** The colour rules by part id, the kind an order has. */
  rules: Record<string, ColourRule[]>;
  /**
   * The product its order asks kits of (spec 11.7a); null for a row by hand or of an order for a
   * single part. Left out where nothing reads it.
   */
  productId?: string | null;
  progress: Record<string, PartProgress>;
  /** The target is met and nothing prints (spec 5.6). */
  done: boolean;
}

/** An ordered list of rows on a location or a printer, with conditions (spec 4, 6). */
export interface Queue {
  id: string;
  owner: QueueOwner;
  preset: QueuePreset | null;
  /** The name a person gave; null shows the preset's name in the reader's language. */
  name: string | null;
  /** 0 for Manual, then 1 to n. */
  position: number;
  ends: QueueEnds;
  spoolLasts: boolean;
  /** Its colour on the time bars: a palette name such as `series-2`, or `#rrggbb`. */
  colour: string;
  /** The scheduler that picks its plates: `player`, or an outside scheduler's id (spec 11.6b). */
  schedulerId: string;
  /**
   * The days of the week its prints may run on, 1 Monday to 7 Sunday, in the location's zone: a
   * print passes when every day it runs on is one of them (spec 6.6). Null or left out: any day.
   */
  days?: number[] | null;
  /** Its prints start at this moment or later (spec 6.6); null or left out: no limit. */
  from?: Date | null;
  /** Its prints end at this moment or earlier (spec 6.6); null or left out: no limit. */
  to?: Date | null;
  /**
   * Who may be on shift when its plates can be taken off (queue who is on shift spec): four lists
   * of user ids, an empty list off. Left out: no such condition.
   */
  shift?: QueueShift;
  /** Active rows first by group and position, done rows after them. */
  rows: QueueRow[];
}

/**
 * Where a row goes among the groups of its queue: into an existing group, or a new group at a place,
 * `newAt` 1 for first and n + 1 for last.
 */
export type GroupChoice = { join: number } | { newAt: number };

/** A change to the queues or rows that the rules refuse. */
export class QueueRuleError extends Error {
  readonly code:
    | 'not_found'
    | 'manual_fixed'
    | 'order_mismatch'
    | 'no_variant'
    | 'mixed_parts'
    | 'no_target'
    | 'no_name'
    | 'bad_colour'
    | 'plate_archived'
    | 'too_many'
    | 'bad_window';

  constructor(code: QueueRuleError['code'], message: string) {
    super(message);
    this.name = 'QueueRuleError';
    this.code = code;
  }
}

/** Progress of each target part from what the row's runs made (spec 8.2). */
export function rowProgress(
  targets: Record<string, number>,
  made: Record<string, number>,
  printing: Record<string, number>,
): Record<string, PartProgress> {
  return Object.fromEntries(
    Object.entries(targets).map(([partId, target]) => {
      const m = made[partId] ?? 0;
      const p = printing[partId] ?? 0;
      return [partId, { target, made: m, printing: p, left: Math.max(0, target - m - p) }];
    }),
  );
}

/**
 * Progress of a row from an order (shared order counter spec 5.4): `caps` by part, null for none;
 * `made` and `printing` its own share; `counters` the order's counter by part. A part the order does
 * not need has nothing left.
 */
export function orderRowProgress(
  caps: Record<string, number | null>,
  made: Record<string, number>,
  printing: Record<string, number>,
  counters: Record<string, OrderCounter>,
): Record<string, PartProgress> {
  return Object.fromEntries(
    Object.entries(caps).map(([partId, cap]) => {
      const m = made[partId] ?? 0;
      const p = printing[partId] ?? 0;
      const order = counters[partId] ?? { needed: 0, made: 0, printing: 0, left: 0 };
      const capLeft = cap === null ? order.left : Math.max(0, cap - m - p);
      const left = Math.min(order.left, capLeft);
      return [partId, { target: cap, made: m, printing: p, left, order }];
    }),
  );
}

/** A row needs a plate while any of its parts is still needed (spec 8.2). */
export function rowNeedsPlate(progress: Record<string, PartProgress>): boolean {
  return Object.values(progress).some((part) => part.left > 0);
}

/**
 * Done: nothing of any part is left and nothing of the row prints (spec 5.6, shared order counter
 * spec 5.7).
 */
export function rowDone(progress: Record<string, PartProgress>): boolean {
  return Object.values(progress).every((part) => part.left === 0 && part.printing === 0);
}

/** What a run tells the counts of rows and orders (spec 8.2). */
export interface CountedRun {
  state: RunState;
  outcome: RunOutcome | null;
  /** The parts the run makes, by part: its allocation lines, or its yields for a print by hand. */
  made: Record<string, number>;
  /** Its rejects by part; at most what it makes counts. */
  rejects: Record<string, number>;
}

/**
 * Made and printing by part from runs: a complete run adds what it made less its rejects, a run that
 * has not ended adds what it will make, a failed or cancelled run adds nothing (spec 8.2). A run in an
 * unclear state still counts as printing, so its parts do not return to the row before it is known.
 */
export function runCounts(runs: CountedRun[]): {
  made: Record<string, number>;
  printing: Record<string, number>;
} {
  const made: Record<string, number> = {};
  const printing: Record<string, number> = {};
  for (const run of runs) {
    if (run.state === 'ended') {
      if (run.outcome !== 'complete') continue;
      for (const [partId, count] of Object.entries(run.made)) {
        const good = count - Math.min(count, run.rejects[partId] ?? 0);
        if (good > 0) made[partId] = (made[partId] ?? 0) + good;
      }
    } else {
      for (const [partId, count] of Object.entries(run.made)) {
        printing[partId] = (printing[partId] ?? 0) + count;
      }
    }
  }
  return { made, printing };
}
