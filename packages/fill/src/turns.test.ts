import { type Outline, type Point, place } from 'platenest';
import { describe, expect, it } from 'vitest';
import { compactTurn } from './turns.ts';

const polygon = (...outer: Point[]): Outline => [{ outer, holes: [] }];
const bar = polygon([0, 0], [60, 0], [60, 12], [0, 12]);
const turned = (outline: Outline, angle: number) => place(outline, { item: 0, x: 0, y: 0, angle });

describe('compactTurn', () => {
  it('turns a tilted part back by the least that gives the smallest box', () => {
    expect(compactTurn(turned(bar, 30))).toBeCloseTo(-30);
    expect(compactTurn(turned(bar, 80))).toBeCloseTo(10);
    expect(compactTurn(turned(bar, -170))).toBeCloseTo(-10);
  });

  it('leaves a part alone that lies that way already, or as good as that', () => {
    expect(compactTurn(bar)).toBe(0);
    expect(compactTurn(turned(bar, 90))).toBe(0);
    expect(compactTurn(turned(bar, 0.05))).toBe(0);
  });

  it('leaves a round part alone', () => {
    const corner = (i: number): Point => [
      20 * Math.cos((i * Math.PI) / 60 + 0.01),
      20 * Math.sin((i * Math.PI) / 60 + 0.01),
    ];
    expect(compactTurn(polygon(...Array.from({ length: 120 }, (_, i) => corner(i))))).toBe(0);
  });

  it('counts every piece of a part', () => {
    const feet: Outline = [
      ...polygon([0, 0], [10, 0], [10, 10], [0, 10]),
      ...polygon([50, 0], [60, 0], [60, 10], [50, 10]),
    ];
    expect(compactTurn(turned(feet, 25))).toBeCloseTo(-25);
  });
});
