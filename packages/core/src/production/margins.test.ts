import { describe, expect, it } from 'vitest';
import { marginFor, requiredFor } from './margins.ts';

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
