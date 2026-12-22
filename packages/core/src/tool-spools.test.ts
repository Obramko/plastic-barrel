import { describe, expect, it } from 'vitest';
import type { PrinterView } from './hooks.ts';
import {
  headsForSlots,
  loadedOn,
  type StoredTool,
  toolsAfterReport,
  toolsOfSlots,
  viewForSlots,
} from './tool-spools.ts';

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

describe('viewForSlots', () => {
  const empty = { since, by: 'by_hand' as const };
  const spool = { id: '57' };
  const view = {
    spool,
    tools: [
      { ...tool(0), spool },
      { ...tool(1, { empty }), spool: null },
    ],
  } as unknown as PrinterView;
  const slot = (number: number, grams: number) => ({
    slot: number,
    grams,
    feed: 'tool' as const,
  });

  it('a plate of one tool sees what that tool holds', () => {
    expect(viewForSlots(view, [slot(0, 12)])).toMatchObject({ spool, empty: null });
    expect(viewForSlots(view, [slot(0, 0), slot(1, 12)])).toMatchObject({ spool: null, empty });
  });

  it('a plate of several tools is stopped by an empty one, unless a spool goes on it', () => {
    const slots = [slot(0, 5), slot(1, 12)];
    expect(viewForSlots(view, slots)).toMatchObject({ spool, empty });
    expect(viewForSlots(view, slots, [1])).toMatchObject({ spool, empty: null });
  });

  it('a printer without tools stays as it is', () => {
    const plain = { spool, tools: [] } as unknown as PrinterView;
    expect(viewForSlots(plain, [slot(1, 12)])).toBe(plain);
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

describe('headsForSlots', () => {
  const slot = (number: number, grams: number, feed: 'tool' | 'pause' = 'tool') => ({
    slot: number,
    grams,
    feed,
  });
  const luna = { name: 'Luna', tools: [{ tool: 0 }, { tool: 1 }] };

  it('gives each tool the plate uses, with what it holds and its own slots', () => {
    expect(headsForSlots(luna, [slot(1, 5), slot(0, 12)])).toEqual([
      { tool: 0, holds: { tool: 0 }, slots: [slot(0, 12)] },
      { tool: 1, holds: { tool: 1 }, slots: [slot(1, 5)] },
    ]);
    expect(headsForSlots(luna, [slot(0, 0), slot(1, 12)])).toEqual([
      { tool: 1, holds: { tool: 1 }, slots: [slot(1, 12)] },
    ]);
  });

  it('slots changed at a pause are all tool 0', () => {
    const slots = [slot(0, 5, 'pause'), slot(1, 5, 'pause')];
    expect(headsForSlots(luna, slots)).toEqual([{ tool: 0, holds: { tool: 0 }, slots }]);
  });

  it('a printer without tools, or a file that names no slot, is one head', () => {
    const mittens = { name: 'Mittens', tools: [] };
    const slots = [slot(0, 5), slot(1, 5)];
    expect(headsForSlots(mittens, slots)).toEqual([{ tool: null, holds: mittens, slots }]);
    expect(headsForSlots(luna, [])).toEqual([{ tool: null, holds: luna, slots: [] }]);
  });

  it('a tool the printer does not list holds what the printer does', () => {
    expect(headsForSlots(luna, [slot(3, 5)])).toEqual([
      { tool: 3, holds: luna, slots: [slot(3, 5)] },
    ]);
  });
});
