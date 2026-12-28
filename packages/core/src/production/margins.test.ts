import { describe, expect, it } from 'vitest';
import { joinMargins, marginFor, requiredFor } from './margins.ts';

describe('margins', () => {
  it('10 percent on clip A in a batch of 100 wands plans 110 clips', () => {
    expect(requiredFor(100, 1) + marginFor({ kind: 'percent', value: 10 }, 100, 1)).toBe(110);
  });

  it('10 percent in a batch of 3 wands plans 4', () => {
    expect(requiredFor(3, 1) + marginFor({ kind: 'percent', value: 10 }, 3, 1)).toBe(4);
  });

  it('a count margin of 5 adds 5 whatever the batch', () => {
    expect(marginFor({ kind: 'count', value: 5 }, 1, 1)).toBe(5);
    expect(marginFor({ kind: 'count', value: 5 }, 200, 3)).toBe(5);
  });

  it('no margin adds 0', () => {
    expect(marginFor(null, 100, 2)).toBe(0);
    expect(requiredFor(100, 2)).toBe(200);
  });

  it('a percentage counts every part of the line', () => {
    expect(marginFor({ kind: 'percent', value: 10 }, 5, 2)).toBe(1);
    expect(marginFor({ kind: 'percent', value: 0 }, 5, 2)).toBe(0);
  });
});

describe('joinMargins', () => {
  const percent = (value: number) => ({ kind: 'percent' as const, value });
  const count = (value: number) => ({ kind: 'count' as const, value });

  it('adds up two counts, and keeps a count next to no margin', () => {
    expect(
      joinMargins({ margin: count(3), quantity: 1 }, { margin: count(4), quantity: 2 }),
    ).toEqual({ margin: count(7), exact: true });
    expect(joinMargins({ margin: null, quantity: 1 }, { margin: count(4), quantity: 2 })).toEqual({
      margin: count(4),
      exact: true,
    });
  });

  it('weighs two percentages by their quantities and rounds up', () => {
    const join = (a: number | null, qa: number, b: number | null, qb: number) =>
      joinMargins(
        { margin: a === null ? null : percent(a), quantity: qa },
        { margin: b === null ? null : percent(b), quantity: qb },
      ).margin;
    expect(join(10, 2, 10, 5)).toEqual(percent(10));
    expect(join(10, 1, 20, 1)).toEqual(percent(15));
    expect(join(10, 2, null, 1)).toEqual(percent(7));
  });

  it('is no margin for two lines without one', () => {
    expect(joinMargins({ margin: null, quantity: 1 }, { margin: null, quantity: 1 })).toEqual({
      margin: null,
      exact: true,
    });
  });

  it('keeps the percentage of a percentage and a count, and says it is not exact', () => {
    expect(
      joinMargins({ margin: count(5), quantity: 1 }, { margin: percent(10), quantity: 1 }),
    ).toEqual({ margin: percent(5), exact: false });
  });
});
