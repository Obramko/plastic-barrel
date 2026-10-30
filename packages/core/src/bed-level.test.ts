import { describe, expect, it } from 'vitest';
import {
  deviationMm,
  exceedsLimit,
  limitFor,
  matricesEqual,
  resolveBedLimits,
} from './bed-level.ts';

describe('deviationMm', () => {
  it('is the highest point minus the lowest', () => {
    expect(
      deviationMm([
        [0.1, 0.3],
        [0.05, -0.12],
      ]),
    ).toBe(0.42);
  });

  it('does not change when the whole mesh is shifted', () => {
    expect(
      deviationMm([
        [0.1 + 0.37, 0.3 + 0.37],
        [0.05 + 0.37, -0.12 + 0.37],
      ]),
    ).toBe(0.42);
  });

  it('is null when there are no points', () => {
    expect(deviationMm([])).toBeNull();
    expect(deviationMm([[]])).toBeNull();
  });

  it('rounds to a micrometre', () => {
    expect(deviationMm([[0.1, 0.6]])).toBe(0.5);
  });
});

describe('exceedsLimit', () => {
  it('is false at the limit and true above it', () => {
    expect(exceedsLimit(0.5, 0.5)).toBe(false);
    expect(exceedsLimit(0.51, 0.5)).toBe(true);
  });
});

describe('resolveBedLimits', () => {
  it('doubles the controlled limit for quick checks when the quick limit is unset', () => {
    expect(resolveBedLimits({ bedLimitMm: 0.5, bedQuickLimitMm: 0 })).toEqual({
      controlledMm: 0.5,
      quickMm: 1,
    });
  });

  it('keeps a quick limit that is set', () => {
    expect(resolveBedLimits({ bedLimitMm: 0.5, bedQuickLimitMm: 0.8 })).toEqual({
      controlledMm: 0.5,
      quickMm: 0.8,
    });
  });

  it('doubles a small controlled limit too', () => {
    expect(resolveBedLimits({ bedLimitMm: 0.1, bedQuickLimitMm: 0 }).quickMm).toBe(0.2);
  });
});

describe('limitFor', () => {
  const limits = { controlledMm: 0.5, quickMm: 1 };

  it('picks the quick limit for quick checks', () => {
    expect(limitFor('quick', limits)).toBe(1);
  });

  it('picks the controlled limit for controlled checks', () => {
    expect(limitFor('controlled', limits)).toBe(0.5);
  });
});

describe('matricesEqual', () => {
  it('is true for a copy', () => {
    const matrix = [
      [0.1, 0.2],
      [0.3, 0.4],
    ];
    expect(
      matricesEqual(
        matrix,
        matrix.map((row) => [...row]),
      ),
    ).toBe(true);
  });

  it('is false when one value differs in the last digit', () => {
    expect(matricesEqual([[0.1]], [[0.10000000000000002]])).toBe(false);
  });

  it('is false for different shapes', () => {
    expect(matricesEqual([[0.1, 0.2]], [[0.1], [0.2]])).toBe(false);
    expect(matricesEqual([[0.1, 0.2]], [[0.1]])).toBe(false);
  });
});
