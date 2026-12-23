import type { PastRun } from './history.ts';
import type { BarRun, PlannedStart } from './queries.ts';

/** A print on a printer's band: a pass of a file that repeats its plate has a loop, others have none. */
export interface LoopItem {
  loop: { id: string; pass: number } | null;
  from: string;
  to: string;
}

/** Below this many pixels a pass has no border of its own: the borders would run together. */
export const PASS_PX = 8;

/**
 * The bars of the loops among a printer's prints (repeated G-code design 5.7): the passes of one
 * start of the file that follow each other, as indexes of `items` in time order.
 */
export function loopBars(
  items: readonly LoopItem[],
): Array<{ items: number[]; from: string; to: string }> {
  const order = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => Date.parse(a.item.from) - Date.parse(b.item.from));
  const bars: Array<{ items: number[]; from: string; to: string }> = [];
  let open: string | null = null;
  for (const { item, index } of order) {
    const bar = bars.at(-1);
    if (item.loop !== null && item.loop.id === open && bar !== undefined) {
      bar.items.push(index);
      bar.to = item.to;
    } else if (item.loop !== null) bars.push({ items: [index], from: item.from, to: item.to });
    open = item.loop?.id ?? null;
  }
  return bars;
}

/** How a pass stands in the bar of its loop. */
export interface Joined {
  /** Another pass of the loop stands before it, and after it. */
  before: boolean;
  after: boolean;
  /** The loop prints now, so its passes to come are drawn like it. */
  printing: boolean;
}

/**
 * The classes that make a pass `px` wide one bar with its neighbours: the corners are round at the
 * two ends only, and the border on its left stands between two passes.
 */
export function joinedClass(joined: Joined | undefined, px: number): string {
  if (joined === undefined || (!joined.before && !joined.after)) return 'min-w-1.5';
  return [
    'min-w-px',
    joined.before ? 'rounded-l-none [border-left-style:solid]' : '',
    joined.before && px < PASS_PX ? 'border-l-0' : '',
    joined.after ? 'rounded-r-none border-r-0' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
}

/** What the bar of a loop says of all its passes. */
export interface LoopTotals {
  /** The pass that prints now; null when none does. */
  now: number | null;
  /** How many passes it makes in all; null while nobody knows. */
  passes: number | null;
  /** When the last of them ends; null while nobody knows. */
  endsAt: string | null;
}

/** The bar of one loop. */
export interface LoopBar extends LoopTotals {
  id: string;
  plateName: string;
  rowId: string | null;
  /** From its first pass on the bars to the last one known; `endsAt` may be later. */
  from: string;
  to: string;
  /** How many passes come after `to` that no plate of the forecast stands for. */
  tail: number;
}

/** The loops on one printer's band, and each pass by its key: a run's id or `startKey`. */
export interface Loops {
  bars: LoopBar[];
  joined: Map<string, Joined>;
  totals: Map<string, LoopTotals>;
}

/** What names a plate of the forecast on its printer's band. */
export const startKey = ({ printAt }: Pick<PlannedStart, 'printAt'>) => `start ${printAt}`;

/** The loops of one printer: from its past, its prints and the forecast for it. */
export function loopsOf(
  past: readonly PastRun[],
  runs: readonly BarRun[],
  starts: readonly PlannedStart[],
  now: string,
): Loops {
  const passes = [
    ...past.map((run) => ({ ...run, key: run.runId, from: run.startedAt, to: run.endedAt })),
    ...runs.map((run) => ({
      ...run,
      key: run.runId,
      from: run.startedAt,
      to: run.endsAt ?? now,
      whole: run.ended ? null : run.loop,
    })),
    ...starts.map((start) => ({
      ...start,
      key: startKey(start),
      from: start.printAt,
      to: start.endsAt,
    })),
  ];
  const loops: Loops = { bars: [], joined: new Map(), totals: new Map() };
  for (const { items, from, to } of loopBars(passes)) {
    const mine = items.flatMap((index) => passes[index] ?? []);
    const [first, last] = [mine[0], mine.at(-1)];
    if (first?.loop == null || last?.loop == null) continue;
    const under = mine.find((pass) => 'whole' in pass && pass.whole !== null);
    // A pass under way that nothing follows: its printer says how the rest of the file goes.
    const whole = under === last && 'whole' in last ? last.whole : null;
    const totals: LoopTotals = {
      now: under?.loop?.pass ?? null,
      passes: whole === null ? last.loop.pass : whole.planned,
      endsAt: whole === null ? to : whole.endsAt,
    };
    loops.bars.push({
      ...totals,
      id: first.loop.id,
      plateName: first.plateName,
      rowId: first.rowId,
      from,
      to,
      tail: totals.endsAt === null ? 0 : Math.max(0, (totals.passes ?? 0) - last.loop.pass),
    });
    mine.forEach((pass, index) => {
      loops.totals.set(pass.key, totals);
      loops.joined.set(pass.key, {
        before: index > 0,
        after: index < mine.length - 1,
        printing: under !== undefined,
      });
    });
  }
  return loops;
}
