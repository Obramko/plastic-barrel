import { describe, expect, it } from 'vitest';
import { neededG } from './filament-need.ts';

describe('neededG', () => {
  it('turns the slicer’s grams into what the printer takes', () => {
    expect(neededG(236, 1.27, 1.256)).toBeCloseTo(233.4, 1);
    expect(neededG(236, 1.27, 1.219)).toBeCloseTo(226.52, 2);
  });

  it('keeps the slicer’s grams without either density', () => {
    for (const [slicer, printer] of [
      [null, 1.256],
      [undefined, 1.256],
      [0, 1.256],
      [1.27, null],
      [1.27, 0],
    ] as const) {
      expect(neededG(236, slicer, printer)).toBe(236);
    }
  });
});
