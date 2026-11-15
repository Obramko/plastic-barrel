import { describe, expect, it } from 'vitest';
import { meshExtremes } from './bedMesh.ts';
import { FLUIDD_SCALE, heightColour, inkIsDark, meshReach } from './meshColours.ts';

/** Rows run front to back, each from the lowest X: Mittens has a raised back left corner. */
const points = [
  [-0.01, -0.02, 0.0],
  [-0.03, -0.05, 0.01],
  [0.22, 0.04, 0.02],
];

describe('bed mesh', () => {
  it('finds the highest and the lowest point with their place on the bed', () => {
    expect(meshExtremes({ points, areaMin: [20, 20], areaMax: [220, 220] })).toEqual({
      highest: { z: 0.22, x: 20, y: 220 },
      lowest: { z: -0.05, x: 120, y: 120 },
      columns: 3,
      rows: 3,
    });
  });

  it('leaves the place out when the probed area is unknown', () => {
    expect(meshExtremes({ points, areaMin: null, areaMax: null }).highest).toEqual({
      z: 0.22,
      x: null,
      y: null,
    });
  });

  it('reaches as far from zero as the furthest point, so zero sits in the middle', () => {
    expect(meshReach(points)).toBe(0.22);
    expect(meshReach([[0, 0]])).toBeGreaterThan(0);
  });

  it('runs Fluidd’s scale from blue below through yellow at zero to red above', () => {
    expect(heightColour(-0.22, 0.22)).toBe(FLUIDD_SCALE[0]);
    expect(heightColour(0, 0.22)).toBe(FLUIDD_SCALE[5]);
    expect(heightColour(0.22, 0.22)).toBe(FLUIDD_SCALE[10]);
    expect(heightColour(1, 0.22)).toBe(FLUIDD_SCALE[10]);
    expect(FLUIDD_SCALE).toHaveLength(11);
  });

  it('writes dark numbers on the light middle and light ones on the dark ends', () => {
    expect(inkIsDark(0, 0.22)).toBe(true);
    expect(inkIsDark(0.22, 0.22)).toBe(false);
    expect(inkIsDark(-0.22, 0.22)).toBe(false);
  });
});
