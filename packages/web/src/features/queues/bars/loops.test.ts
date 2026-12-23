import { describe, expect, it } from 'vitest';
import { joinedClass, loopBars, loopsOf } from './loops.ts';
import type { BarRun, PlannedStart } from './queries.ts';

const at = (hour: number) => `2026-10-26T${String(hour).padStart(2, '0')}:00:00.000Z`;
const pass = (id: string | null, hour: number) => ({
  loop: id === null ? null : { id, pass: hour },
  from: at(hour),
  to: at(hour + 1),
});

describe('the bars of files that repeat their plate', () => {
  it('join the passes of one loop, in time order', () => {
    expect(loopBars([pass('wands', 9), pass('wands', 8), pass('wands', 10)])).toEqual([
      { items: [1, 0, 2], from: at(8), to: at(11) },
    ]);
  });

  it('are none for ordinary prints, and end where another print or loop begins', () => {
    const items = [pass(null, 7), pass('wands', 8), pass('mice', 9), pass(null, 10)];
    expect(loopBars([...items, pass('mice', 11)])).toEqual([
      { items: [1], from: at(8), to: at(9) },
      { items: [2], from: at(9), to: at(10) },
      { items: [4], from: at(11), to: at(12) },
    ]);
  });

  it('have a border between two passes, and none once a pass is under eight pixels', () => {
    const middle = { before: true, after: true, printing: false };
    expect(joinedClass(middle, 8)).not.toContain('border-l-0');
    expect(joinedClass(middle, 7.9)).toContain('border-l-0');
    expect(joinedClass({ ...middle, before: false }, 3)).not.toContain('border-l-0');
    expect(joinedClass(undefined, 3)).toBe('min-w-1.5');
  });

  it('go from a pass under way into the forecast, and count the passes nothing stands for', () => {
    const run = (planned: number | null) =>
      ({
        runId: 'r3',
        plateName: 'Handles',
        rowId: 'wands',
        startedAt: at(8),
        endsAt: at(9),
        ended: false,
        loop: { id: 'r1', pass: 3, planned, endsAt: planned === null ? null : at(13) },
      }) as BarRun;
    const start = { printAt: at(9), endsAt: at(10), loop: { id: 'r1', pass: 4 } } as PlannedStart;
    // The scheduler has the farm end it after the fourth pass, whatever the file says.
    expect(loopsOf([], [run(7)], [start], at(8)).bars).toMatchObject([
      { now: 3, passes: 4, endsAt: at(10), tail: 0 },
    ]);
    // Nobody ends a print a person started: the file does.
    expect(loopsOf([], [run(7)], [], at(8)).bars).toMatchObject([
      { now: 3, passes: 7, endsAt: at(13), tail: 4 },
    ]);
    expect(loopsOf([], [run(null)], [], at(8)).bars).toMatchObject([
      { now: 3, passes: null, endsAt: null, tail: 0 },
    ]);
  });
});
