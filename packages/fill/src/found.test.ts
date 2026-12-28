import { describe, expect, it } from 'vitest';
import { bedsOf, type Found, leftOut, MOST, missing, NOTHING } from './found.ts';

describe('what is missing', () => {
  const found = (counts: number[], aimed: number): Found => ({
    beds: new Map(counts.map((count) => [count, []])),
    most: Math.max(0, ...counts),
    aimed,
    tried: aimed,
  });

  it('everything at the start', () => {
    expect(missing(NOTHING, { counts: [1, 5], most: true })).toEqual({
      counts: [1, 5],
      upTo: MOST,
    });
    expect(missing(NOTHING, { counts: [1, 5], most: false })).toEqual({ counts: [1, 5], upTo: 5 });
    expect(missing(NOTHING, { counts: [], most: false })).toBeNull();
  });

  it('nothing once the search ended, though 20 did not fit', () => {
    const wanted = { counts: [1, 5, 20], most: true };
    expect(missing(found([1, 5, 14], MOST), wanted)).toBeNull();
    expect(leftOut(found([1, 5, 14], MOST), wanted)).toEqual({ tooMany: [20], unfinished: [] });
    expect(leftOut(found([1, 5], 0), wanted)).toEqual({ tooMany: [], unfinished: [] });
  });

  it('a count added below the largest needs a bed but no climb', () => {
    expect(missing(found([1, 5, 14], MOST), { counts: [1, 5, 7], most: true })).toEqual({
      counts: [7],
      upTo: 0,
    });
  });

  it('a count above the last aim, and the largest ticked later, need a climb', () => {
    expect(missing(found([1, 5], 5), { counts: [1, 5, 8], most: false })).toEqual({
      counts: [8],
      upTo: 8,
    });
    expect(missing(found([1, 5], 5), { counts: [1, 5], most: true })).toEqual({
      counts: [],
      upTo: MOST,
    });
  });

  it('a count equal to the largest gives one bed', () => {
    expect(bedsOf(found([1, 5, 10, 14], MOST), { counts: [10, 1, 14, 20], most: true })).toEqual([
      1, 10, 14,
    ]);
    expect(bedsOf(found([1, 5, 14], MOST), { counts: [1, 5], most: false })).toEqual([1, 5]);
  });
});
