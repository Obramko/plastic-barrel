import { describe, expect, it } from 'vitest';
import {
  excludedParts,
  RecountError,
  rejectsWithSkipped,
  settlement,
  spreadRejects,
} from './outcome.ts';
import type { AllocationLine } from './run.ts';

const line = (orderId: string | null, partId: string, count: number): AllocationLine => ({
  orderId,
  partId,
  count,
});

/** A cat wand toy plate: 3 clips and a handle for an order, 2 more clips for none. */
const allocation = [
  line('wands', 'clip-a', 3),
  line('wands', 'handle', 1),
  line(null, 'clip-a', 2),
];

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
  it('a good clear keeps the known rejects on the run', () => {
    expect(settlement(allocation, 'good', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 1 },
      details: null,
    });
    expect(settlement(allocation, 'repeat', {})).toEqual({
      rejects: {},
      details: null,
    });
  });

  it('all rejected rejects every part the run made', () => {
    expect(settlement(allocation, 'all_rejected', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 5, handle: 1 },
      details: null,
    });
  });

  it('repair, all rejected rejects every part the run made, as all rejected does', () => {
    expect(settlement(allocation, 'repair_all_rejected', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 5, handle: 1 },
      details: null,
    });
  });

  it('some rejected waits for the numbers', () => {
    expect(settlement(allocation, 'some_rejected', { 'clip-a': 1 })).toEqual({
      rejects: { 'clip-a': 1 },
      details: 'needs_details',
    });
    // A run that made no parts has no numbers to wait for.
    expect(settlement([], 'some_rejected', {})).toEqual({ rejects: {}, details: null });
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
