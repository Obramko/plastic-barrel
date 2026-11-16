import { describe, expect, it } from 'vitest';
import {
  type BedScrew,
  cornerLayout,
  probedAt,
  type ScrewResult,
  screwPlace,
  screwsVerdict,
} from './screws.ts';

const BED = { minX: 0, minY: 0, maxX: 220, maxY: 220 };
const CORNERS: BedScrew[] = [
  { id: 'screw1', x: 30, y: 30 },
  { id: 'screw2', x: 190, y: 30 },
  { id: 'screw3', x: 190, y: 190 },
  { id: 'screw4', x: 30, y: 190 },
];

function result(id: string, z: number, sign: 'CW' | 'CCW', adjust: string): ScrewResult {
  return { id, z, sign, adjust, base: id === 'screw1' };
}

describe('the place of a screw on the bed', () => {
  it('cuts the bed in thirds each way, the front at the lowest Y', () => {
    expect(CORNERS.map((screw) => screwPlace(screw, BED))).toEqual([
      'front left',
      'front right',
      'back right',
      'back left',
    ]);
    expect(screwPlace({ x: 110, y: 110 }, BED)).toBe('centre');
    expect(screwPlace({ x: 110, y: 20 }, BED)).toBe('front centre');
    expect(screwPlace({ x: 10, y: 110 }, BED)).toBe('middle left');
    expect(screwPlace({ x: 215, y: 110 }, BED)).toBe('middle right');
    expect(screwPlace({ x: 110, y: 200 }, BED)).toBe('back centre');
  });

  it('reads the bed from its limits, not from 0', () => {
    const offset = { minX: -20, minY: -10, maxX: 200, maxY: 210 };
    expect(screwPlace({ x: 0, y: 0 }, offset)).toBe('front left');
  });
});

describe('the corner layout', () => {
  it('fits four screws, two on each half, a front and a back one in each', () => {
    expect(cornerLayout(CORNERS, BED)).toBe(true);
    const shuffled = [CORNERS[2], CORNERS[0], CORNERS[3], CORNERS[1]] as BedScrew[];
    expect(cornerLayout(shuffled, BED)).toBe(true);
  });

  it('does not fit three screws, five, or four on a line', () => {
    expect(cornerLayout(CORNERS.slice(0, 3), BED)).toBe(false);
    expect(cornerLayout([...CORNERS, { id: 'screw5', x: 110, y: 110 }], BED)).toBe(false);
    const front = CORNERS.map((screw, index) => ({ ...screw, x: 20 + index * 50, y: 30 }));
    expect(cornerLayout(front, BED)).toBe(false);
    const leftHeavy = [...CORNERS.slice(0, 3), { id: 'screw4', x: 190, y: 110 }];
    expect(cornerLayout(leftHeavy, BED)).toBe(false);
  });
});

describe('the verdict of a measurement', () => {
  const results = [
    result('screw1', 2.36, 'CW', '00:00'),
    result('screw2', 2.43, 'CCW', '00:08'),
    result('screw3', 2.29, 'CW', '00:08'),
    result('screw4', 2.37, 'CCW', '00:01'),
  ];

  it('compares heights to the base, not Klipper’s turns', () => {
    const verdict = screwsVerdict(results, 0.05, CORNERS, BED);
    expect(verdict.screws).toEqual([
      { id: 'screw1', state: 'base', diffMm: 0 },
      { id: 'screw2', state: 'turn', diffMm: 0.07 },
      { id: 'screw3', state: 'turn', diffMm: -0.07 },
      { id: 'screw4', state: 'level', diffMm: 0.01 },
    ]);
    expect(verdict.out).toBe(2);
    expect(verdict.of).toBe(3);
    expect(verdict.maxDiffMm).toBe(0.07);
    expect(verdict.message).toBe(
      'front right CCW 00:08, back right CW 00:08; 2 of 3 out of 0.05 mm',
    );
  });

  it('a screw right at the tolerance is level', () => {
    const verdict = screwsVerdict(
      [
        result('screw1', 2.36, 'CW', '00:00'),
        result('screw2', 2.41, 'CCW', '00:06'),
        result('screw3', 2.36, 'CW', '00:00'),
      ],
      0.05,
      CORNERS,
      BED,
    );
    expect(verdict.screws[1]?.state).toBe('level');
    expect(verdict.message).toBe('all level within 0.05 mm');
    expect(verdict.out).toBe(0);
  });

  it('a screw the config no longer lists keeps its id in the message', () => {
    const verdict = screwsVerdict(results, 0.05, [], BED);
    expect(verdict.message).toBe('screw2 CCW 00:08, screw3 CW 00:08; 2 of 3 out of 0.05 mm');
  });
});

describe('the probe on the console', () => {
  it('reads where the probe touched, in the old and the new wording', () => {
    expect(probedAt('// probe at 205.000,30.000 is z=2.360000')).toEqual({ x: 205, y: 30 });
    expect(probedAt('probe at -5.500,30.000 is z=-0.120000')).toEqual({ x: -5.5, y: 30 });
    expect(probedAt('// probe: at 190.000,30.000 bed will contact at z=2.430000')).toEqual({
      x: 190,
      y: 30,
    });
  });

  it('is null for any other line', () => {
    expect(
      probedAt('// front right screw : x=190.0, y=30.0, z=2.43000 : adjust CCW 00:08'),
    ).toBeNull();
    expect(probedAt('// Result: at 190.000,30.000 estimate contact at z=2.430000')).toBeNull();
    expect(probedAt('ok')).toBeNull();
  });
});
