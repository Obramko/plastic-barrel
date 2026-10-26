import { describe, expect, it } from 'vitest';
import { circleBed, describeBed, rectangleBed } from './bed.ts';

describe('describeBed', () => {
  it('reads a rectangle from its corners', () => {
    expect(
      describeBed([
        [0, 0],
        [220, 0],
        [220, 215],
        [0, 215],
      ]),
    ).toEqual({ shape: 'rectangle', width: 220, depth: 215, originX: 0, originY: 0 });
  });

  it('reads a round delta bed centred on 0,0 with its negative origin', () => {
    const bed = describeBed(circleBed(180));
    expect(bed.shape).toBe('circle');
    expect(bed.width).toBeCloseTo(180);
    expect(bed.depth).toBeCloseTo(180);
    expect(bed.originX).toBeCloseTo(-90);
    expect(bed.originY).toBeCloseTo(-90);
  });

  it('calls any other outline a polygon, sized by its bounding box', () => {
    expect(
      describeBed([
        [0, 0],
        [250, 0],
        [250, 200],
        [230, 210],
        [0, 210],
      ]),
    ).toEqual({ shape: 'polygon', width: 250, depth: 210, originX: 0, originY: 0 });
  });

  it('does not call a four-point outline with a slanted edge a rectangle', () => {
    expect(
      describeBed([
        [0, 0],
        [200, 0],
        [210, 200],
        [0, 200],
      ]).shape,
    ).toBe('polygon');
  });

  it('refuses an outline of fewer than three points', () => {
    expect(() =>
      describeBed([
        [0, 0],
        [200, 0],
      ]),
    ).toThrow(RangeError);
  });
});

describe('bed builders', () => {
  it('builds a rectangle from the origin', () => {
    expect(rectangleBed(235, 235)).toEqual([
      [0, 0],
      [235, 0],
      [235, 235],
      [0, 235],
    ]);
  });

  it('builds a circle of 72 points around 0,0', () => {
    const points = circleBed(100);
    expect(points).toHaveLength(72);
    for (const [x, y] of points) expect(Math.hypot(x, y)).toBeCloseTo(50, 1);
  });
});
