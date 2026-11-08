import { describe, expect, it } from 'vitest';
import type { AllocationLine } from '../production/order-book.ts';
import {
  excludedParts,
  forgiveUntaken,
  goodLines,
  RecountError,
  rejectChange,
  rejectsWithSkipped,
  runningLines,
  settlement,
  spreadRejects,
} from './outcome.ts';

const line = (batchId: string, partId: string, count: number): AllocationLine => ({
  orderId: `order-${batchId}`,
  batchId,
  partId,
  count,
});

/** Two batches of the cat wand toy: batch 1 wants 3 clips, batch 2 wants 2 more. */
const allocation = [line('b1', 'clip-a', 3), line('b1', 'handle', 1), line('b2', 'clip-a', 2)];

describe('excludedParts', () => {
  const objects = [
    { name: 'clip_a_1', partId: 'clip-a' },
    { name: 'clip_a_2', partId: 'clip-a' },
    { name: 'handle_1', partId: 'handle' },
    { name: 'purge_tower', partId: null },
  ];

  it('counts excluded objects per part', () => {
    expect(excludedParts(['clip_a_1', 'clip_a_2', 'handle_1'], objects)).toEqual({
      'clip-a': 2,
      handle: 1,
    });
  });

  it('ignores names that are not in the list and objects with no part', () => {
    expect(excludedParts(['purge_tower', 'unknown_object'], objects)).toEqual({});
  });

  it('answers nothing when the printer reported no list', () => {
    expect(excludedParts(null, objects)).toEqual({});
  });

  it('matches names without regard to case, as Klipper upper-cases them', () => {
    expect(excludedParts(['CLIP_A_1', 'HANDLE_1', 'PURGE_TOWER'], objects)).toEqual({
      'clip-a': 1,
      handle: 1,
    });
    const slicer = [
      { name: 'Feather Clip A', partId: 'clip-a' },
      { name: 'HANDLE_2', partId: 'handle' },
    ];
    expect(excludedParts(['FEATHER CLIP A', 'handle_2'], slicer)).toEqual({
      'clip-a': 1,
      handle: 1,
    });
  });
});

describe('goodLines', () => {
  it('takes rejects from the last line first', () => {
    expect(goodLines(allocation, { 'clip-a': 1 })).toEqual([
      line('b1', 'clip-a', 3),
      line('b1', 'handle', 1),
      line('b2', 'clip-a', 1),
    ]);
  });

  it('a reject larger than the last line goes on to the line before', () => {
    expect(goodLines(allocation, { 'clip-a': 3 })).toEqual([
      line('b1', 'clip-a', 2),
      line('b1', 'handle', 1),
    ]);
  });

  it('leaves the lines alone when nothing is rejected', () => {
    expect(goodLines(allocation, {})).toEqual(allocation);
  });

  it('takes no more than the allocation holds', () => {
    expect(goodLines(allocation, { handle: 5 })).toEqual([
      line('b1', 'clip-a', 3),
      line('b2', 'clip-a', 2),
    ]);
  });
});

describe('rejectChange', () => {
  it('rejectChange lowering 2 to 1 lands one clip on the first line', () => {
    const single = [line('b1', 'clip-a', 3)];
    expect(rejectChange(single, { 'clip-a': 2 }, { 'clip-a': 1 })).toEqual({
      land: [line('b1', 'clip-a', 1)],
      takeBack: {},
    });
  });

  it('lands on the later batch first, because it lost its clips first', () => {
    expect(rejectChange(allocation, { 'clip-a': 2 }, { 'clip-a': 1 })).toEqual({
      land: [line('b2', 'clip-a', 1)],
      takeBack: {},
    });
  });

  it('lands on the earlier batch when the later one is already whole', () => {
    // Three rejected took batch 2's two clips and one of batch 1's; lowering to 2 gives batch 1 its clip.
    expect(rejectChange(allocation, { 'clip-a': 3 }, { 'clip-a': 2 })).toEqual({
      land: [line('b1', 'clip-a', 1)],
      takeBack: {},
    });
  });

  it('lowering to none lands everything that was rejected', () => {
    expect(rejectChange(allocation, { 'clip-a': 3 }, {})).toEqual({
      land: [line('b1', 'clip-a', 1), line('b2', 'clip-a', 2)],
      takeBack: {},
    });
  });

  it('rejectChange raising takes back the difference', () => {
    expect(rejectChange(allocation, { 'clip-a': 1 }, { 'clip-a': 3, handle: 1 })).toEqual({
      land: [],
      takeBack: { 'clip-a': 2, handle: 1 },
    });
  });

  it('takes back no more than the allocation yielded', () => {
    expect(rejectChange(allocation, {}, { 'clip-a': 10 })).toEqual({
      land: [],
      takeBack: { 'clip-a': 5 },
    });
    expect(rejectChange(allocation, { 'clip-a': 3 }, { 'clip-a': 10 })).toEqual({
      land: [],
      takeBack: { 'clip-a': 2 },
    });
  });

  it('takes back nothing when nothing is left to reject', () => {
    expect(rejectChange(allocation, { 'clip-a': 8 }, { 'clip-a': 10 })).toEqual({
      land: [],
      takeBack: {},
    });
  });

  it('a reject for a part with no line lands and takes back nothing', () => {
    expect(rejectChange(allocation, {}, { 'feather-clip': 2 })).toEqual({ land: [], takeBack: {} });
    expect(rejectChange(allocation, { 'feather-clip': 2 }, {})).toEqual({ land: [], takeBack: {} });
  });

  it('handles a raise and a drop in one change', () => {
    expect(rejectChange(allocation, { 'clip-a': 2 }, { 'clip-a': 1, handle: 1 })).toEqual({
      land: [line('b2', 'clip-a', 1)],
      takeBack: { handle: 1 },
    });
  });

  it('changes nothing when the numbers are the same', () => {
    expect(rejectChange(allocation, { 'clip-a': 1 }, { 'clip-a': 1 })).toEqual({
      land: [],
      takeBack: {},
    });
  });
});

describe('forgiveUntaken', () => {
  it('takes the untaken rejects off what would land, first lines first', () => {
    const land = [line('b1', 'clip-a', 1), line('b2', 'clip-a', 2), line('b1', 'handle', 1)];
    expect(forgiveUntaken(land, { 'clip-a': 2 })).toEqual({
      land: [line('b2', 'clip-a', 1), line('b1', 'handle', 1)],
      forgiven: { 'clip-a': 2 },
    });
  });

  it('forgives no more than would land and lands the remainder', () => {
    const land = [line('b1', 'clip-a', 1)];
    expect(forgiveUntaken(land, { 'clip-a': 3, handle: 4 })).toEqual({
      land: [],
      forgiven: { 'clip-a': 1 },
    });
  });

  it('leaves the lines alone when nothing is untaken', () => {
    const land = [line('b1', 'clip-a', 1)];
    expect(forgiveUntaken(land, {})).toEqual({ land, forgiven: {} });
  });
});

describe('runningLines', () => {
  const ended = {
    allocation,
    state: 'ended' as const,
    outcome: 'complete' as const,
    settledAt: null,
    details: null,
  };

  it('keeps the rule of a run that is still running', () => {
    expect(runningLines({ ...ended, state: 'printing', outcome: null }, {})).toEqual(allocation);
    expect(runningLines(ended, {})).toEqual(allocation);
  });

  it('a run that does not count has no lines', () => {
    expect(runningLines({ ...ended, settledAt: new Date(0) }, {})).toEqual([]);
    expect(runningLines({ ...ended, outcome: 'cancelled' }, {})).toEqual([]);
  });

  it('runningLines counts a settled run that needs details', () => {
    const settled = { ...ended, settledAt: new Date(0), details: 'needs_details' as const };
    expect(runningLines(settled, {})).toEqual(allocation);
  });

  it('a settled run whose rejects are to be checked stops counting', () => {
    const settled = { ...ended, settledAt: new Date(0), details: 'check_rejects' as const };
    expect(runningLines(settled, {})).toEqual([]);
  });

  it('runningLines drops an excluded clip from the last line', () => {
    expect(runningLines(ended, { 'clip-a': 2 })).toEqual([
      line('b1', 'clip-a', 3),
      line('b1', 'handle', 1),
    ]);
  });
});

describe('spreadRejects', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 10, day));
  const runs = [
    ...Array.from({ length: 9 }, (_, index) => ({
      id: `run-${index + 1}`,
      createdAt: at(index + 1),
      count: 6,
    })),
    { id: 'run-10', createdAt: at(10), count: 12 },
  ];

  it('spreadRejects gives 3, 2, 2, 2 and six 1s for 15 over nine runs of 6 and one of 12', () => {
    const spread = spreadRejects(runs, 15);
    expect(Object.values(spread).reduce((sum, count) => sum + count, 0)).toBe(15);
    expect(Object.values(spread).sort((a, b) => b - a)).toEqual([3, 2, 2, 2, 1, 1, 1, 1, 1, 1]);
    // The run of 12 has the largest remainder; the ties among the runs of 6 go to the oldest.
    expect(spread).toEqual({
      'run-1': 2,
      'run-2': 2,
      'run-3': 2,
      'run-4': 1,
      'run-5': 1,
      'run-6': 1,
      'run-7': 1,
      'run-8': 1,
      'run-9': 1,
      'run-10': 3,
    });
  });

  it('a tie goes to the oldest run', () => {
    const tied = [
      { id: 'young', createdAt: at(5), count: 4 },
      { id: 'old', createdAt: at(1), count: 4 },
    ];
    expect(spreadRejects(tied, 1)).toEqual({ old: 1, young: 0 });
  });

  it('no run gets more than it yields', () => {
    const uneven = [
      { id: 'small', createdAt: at(1), count: 1 },
      { id: 'big', createdAt: at(2), count: 10 },
    ];
    expect(spreadRejects(uneven, 11)).toEqual({ small: 1, big: 10 });
    for (let rejected = 0; rejected <= 11; rejected += 1) {
      const spread = spreadRejects(uneven, rejected);
      expect(spread.small).toBeLessThanOrEqual(1);
      expect(spread.big).toBeLessThanOrEqual(10);
      expect((spread.small ?? 0) + (spread.big ?? 0)).toBe(rejected);
    }
  });

  it('refuses a negative or fractional number of rejects', () => {
    for (const rejected of [-1, 1.5, Number.NaN]) {
      expect(() => spreadRejects(runs, rejected)).toThrow(
        expect.objectContaining({ code: 'invalid_count' }),
      );
    }
  });

  it('refuses more rejects than the runs yield', () => {
    expect(() => spreadRejects(runs, 67)).toThrow(RecountError);
    expect(() => spreadRejects(runs, 67)).toThrow(expect.objectContaining({ code: 'too_many' }));
  });
});

describe('settlement', () => {
  it('a good clear lands what the known rejects leave and keeps them on the run', () => {
    expect(settlement(allocation, 'good', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 1 },
      details: null,
      land: [line('b1', 'clip-a', 3), line('b1', 'handle', 1), line('b2', 'clip-a', 1)],
    });
    expect(settlement(allocation, 'repeat', {})).toEqual({
      rejects: {},
      details: null,
      land: allocation,
    });
  });

  it('all rejected rejects every part the run made and lands nothing', () => {
    expect(settlement(allocation, 'all_rejected', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 5, handle: 1 },
      details: null,
      land: [],
    });
  });

  it('some rejected lands nothing and waits for the numbers', () => {
    expect(settlement(allocation, 'some_rejected', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 1 },
      details: 'needs_details',
      land: [],
    });
    // A run that made no parts has no numbers to wait for.
    expect(settlement([], 'some_rejected', {})).toEqual({ rejects: {}, details: null, land: [] });
  });

  it('numbers replace the known rejects, at most what the run made, zeros left out', () => {
    expect(
      settlement(
        allocation,
        { rejects: { 'clip-a': 2, handle: 0, 'laser-mouse': 3 } },
        { handle: 1 },
      ),
    ).toEqual({
      rejects: { 'clip-a': 2 },
      details: null,
      land: [line('b1', 'clip-a', 3), line('b1', 'handle', 1)],
    });
    expect(settlement(allocation, { rejects: { handle: 9 } }, {}).rejects).toEqual({ handle: 1 });
  });

  it('numbers below the skipped parts keep the skipped parts as rejects', () => {
    const settled = settlement(
      allocation,
      { rejects: { 'clip-a': 0 } },
      { 'clip-a': 1 },
      {
        'clip-a': 1,
      },
    );
    expect(settled.rejects).toEqual({ 'clip-a': 1 });
    expect(settled.land).toEqual([
      line('b1', 'clip-a', 3),
      line('b1', 'handle', 1),
      line('b2', 'clip-a', 1),
    ]);
    // Above the floor the numbers stand.
    expect(
      settlement(allocation, { rejects: { 'clip-a': 3 } }, {}, { 'clip-a': 1 }).rejects,
    ).toEqual({ 'clip-a': 3 });
  });
});

describe('rejectsWithSkipped', () => {
  it('raises a part to the parts the printer skipped and leaves the rest alone', () => {
    expect(rejectsWithSkipped({ 'clip-a': 0, handle: 2 }, { 'clip-a': 1, handle: 1 })).toEqual({
      'clip-a': 1,
      handle: 2,
    });
    expect(rejectsWithSkipped({}, { 'clip-a': 2 })).toEqual({ 'clip-a': 2 });
    expect(rejectsWithSkipped({ handle: 1 }, {})).toEqual({ handle: 1 });
  });
});
