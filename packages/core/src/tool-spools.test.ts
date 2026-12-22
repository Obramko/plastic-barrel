import { describe, expect, it } from 'vitest';
import { loadedOn, type StoredTool, toolsAfterReport, toolsOfSlots } from './tool-spools.ts';

const since = new Date('2026-12-22T10:00:00Z');
const entries = [{ filamentProfileId: 'pla', namedColourIds: [] }];
const untracked = { since, changedAt: since, entries };
const tool = (number: number, rest: Partial<StoredTool> = {}): StoredTool => ({
  tool: number,
  spoolId: null,
  untracked: null,
  untrackedLast: null,
  empty: null,
  ...rest,
});

describe('toolsAfterReport', () => {
  it('keeps what a person said while the tool reports no spool, and ends it with one', () => {
    const before = [
      tool(0, { untracked, untrackedLast: entries }),
      tool(1, { empty: { since, by: 'by_hand' } }),
    ];
    expect(toolsAfterReport(before, { 0: null, 1: '57' })).toEqual([
      tool(0, { untracked, untrackedLast: entries }),
      tool(1, { spoolId: '57' }),
    ]);
    expect(toolsAfterReport(before, { 0: '58', 1: null })).toEqual([
      tool(0, { spoolId: '58', untrackedLast: entries }),
      before[1],
    ]);
  });

  it('follows the tools the printer has', () => {
    expect(toolsAfterReport([tool(0), tool(1)], { 0: '57' })).toEqual([tool(0, { spoolId: '57' })]);
    expect(toolsAfterReport([], {})).toEqual([]);
  });
});

describe('loadedOn', () => {
  const spool = null;
  it('reads the tool on a printer with tools, else the printer', () => {
    const tools = [
      { ...tool(0, { untracked }), spool },
      { ...tool(1), spool },
    ];
    expect(loadedOn({ spool, tools }, 0)).toEqual({ spool, untracked, empty: null });
    expect(loadedOn({ spool, tools }, 1)).toEqual({ spool, untracked: null, empty: null });
    expect(loadedOn({ spool, untracked }, 1)).toEqual({ spool, untracked, empty: null });
  });
});

describe('toolsOfSlots', () => {
  const slot = (number: number, grams: number, feed: 'tool' | 'pause' | 'unit' = 'tool') => ({
    slot: number,
    grams,
    feed,
  });

  it('a slot prints with the tool of its number, and an unused one with none', () => {
    expect(toolsOfSlots([slot(0, 0), slot(1, 12)])).toEqual([{ tool: 1, slot: slot(1, 12) }]);
    expect(toolsOfSlots([slot(0, 0), slot(1, 0)]).map(({ tool }) => tool)).toEqual([0, 1]);
  });

  it('slots changed at a pause or by a unit print with tool 0', () => {
    const slots = [slot(0, 5, 'pause'), slot(1, 5, 'pause')];
    expect(toolsOfSlots(slots).map(({ tool }) => tool)).toEqual([0, 0]);
  });

  it('in copy and mirror mode both tools print the one slot', () => {
    for (const mode of ['copy', 'mirror'] as const) {
      expect(toolsOfSlots([slot(0, 20)], mode)).toEqual([
        { tool: 0, slot: slot(0, 20) },
        { tool: 1, slot: slot(0, 20) },
      ]);
    }
  });
});
