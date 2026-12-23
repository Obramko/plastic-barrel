import { describe, expect, it } from 'vitest';
import {
  closeLeg,
  type PrinterDensityOf,
  type SpoolWeightRecord,
  sawUsed,
  setByHand,
  spoolLeft,
  workOutLegs,
} from './spool-weight.ts';

const at = (time: string) => new Date(`2026-12-20T${time}:00Z`);
const CATNIP = '7';
/** Green catnip PETG: 1.213 in Spoolman, more on Whiskers, a little more on Tom, unknown on Luna. */
const densityOf: PrinterDensityOf = (printerId, filamentId) =>
  filamentId !== CATNIP
    ? null
    : printerId === 'whiskers'
      ? 1.256
      : printerId === 'tom'
        ? 1.219
        : null;

const record = (extra: Partial<SpoolWeightRecord> = {}): SpoolWeightRecord => ({
  spoolId: '57',
  registeredAt: at('08:00'),
  seenUsedG: 0,
  density: 1.213,
  printerId: 'whiskers',
  pointUsedG: 0,
  realG: 0,
  legs: [],
  realFrom: [],
  pointAt: at('08:00'),
  notPrintedG: 0,
  runoutAt: null,
  dueAt: null,
  write: null,
  ...extra,
});
const spool = (wholeG: number | null, remainingG: number | null) => ({
  filamentId: CATNIP,
  wholeG,
  remainingG,
});
/** The record after a print used up to `usedG`. */
const used = (from: SpoolWeightRecord, usedG: number) =>
  sawUsed(from, usedG, { mayUse: 'any', at: at('12:00') });
const load = (from: SpoolWeightRecord, printerId: string) => ({
  ...closeLeg(from, from.seenUsedG, at('13:00')),
  printerId,
});

describe('spoolLeft', () => {
  it('corrects a spool that stood on one printer', () => {
    const left = spoolLeft(used(record(), 2882), spool(3000, 118), densityOf);
    expect(left.leftG).toBeCloseTo(15.84, 2);
    expect(left.realG).toBeCloseTo(2984.16, 2);
    expect(left.correction?.printerId).toBe('whiskers');
    expect(left.correction?.share).toBeCloseTo(0.0354, 3);
  });

  it('corrects only the use since the point', () => {
    const point = record({ seenUsedG: 1500, pointUsedG: 1500, realG: 1500 });
    const left = spoolLeft(used(point, 1900), spool(3000, 1100), densityOf);
    expect(left.realG).toBeCloseTo(1914.18, 2);
  });

  it('goes on from Whiskers to Tom and names neither', () => {
    const onTom = used(load(used(record(), 1000), 'tom'), 2000);
    const left = spoolLeft(onTom, spool(3000, 1000), densityOf);
    expect(left.realG).toBeCloseTo(1035.45 + 1004.95, 1);
    expect(left.correction).toEqual({ printerId: null, share: null });
  });

  it('names the earlier printer when the present one adds nothing', () => {
    const onLuna = used(load(used(record(), 1000), 'luna'), 1200);
    const left = spoolLeft(onLuna, spool(3000, 1800), densityOf);
    expect(left.realG).toBeCloseTo(1235.45, 1);
    expect(left.correction?.printerId).toBe('whiskers');
    expect(left.correction?.share).toBeCloseTo(0.0354, 3);
  });

  it('keeps Spoolman’s number while the densities were not read, and corrects it once they are', () => {
    const onTom = load(used(record(), 1000), 'tom');
    expect(onTom.legs).toEqual([{ usedG: 1000, printerId: 'whiskers', density: 1.213 }]);
    expect(spoolLeft(onTom, spool(3000, 2000), null)).toEqual({
      leftG: 2000,
      realG: null,
      correction: null,
    });
    expect(spoolLeft(onTom, spool(3000, 2000), densityOf).leftG).toBeCloseTo(1964.55, 1);
  });

  it('counts each stretch at the density Spoolman had then', () => {
    const before = used(record({ density: 1.27 }), 1000);
    const after = { ...closeLeg(before, 1000, at('13:00')), density: 1.213 };
    const left = spoolLeft(used(after, 1500), spool(3000, 1500), densityOf);
    expect(left.realG).toBeCloseTo((1000 * 1.256) / 1.27 + (500 * 1.256) / 1.213, 3);
  });

  it('leaves the number to Spoolman without a density on the printer or a whole weight', () => {
    const onLuna = used(record({ printerId: 'luna' }), 400);
    expect(spoolLeft(onLuna, spool(1000, 600), densityOf)).toEqual({
      leftG: 600,
      realG: 400,
      correction: null,
    });
    const unknown = spoolLeft(used(record(), 400), spool(null, null), densityOf);
    expect(unknown).toMatchObject({ leftG: null, correction: null });
  });

  it('gives 0 g with a correction for a spool past its end', () => {
    const left = spoolLeft(used(record(), 2950), spool(3000, 50), densityOf);
    expect(left.leftG).toBe(0);
    expect(left.realG).toBeGreaterThan(3000);
    expect(left.correction).not.toBeNull();
  });
});

describe('closeLeg', () => {
  it('adds no stretch without use', () => {
    expect(
      closeLeg(record({ seenUsedG: 5, pointUsedG: 5, realG: 5 }), 5, at('13:00')).legs,
    ).toEqual([]);
  });
});

describe('workOutLegs', () => {
  it('names a printer once, and none that changed nothing', () => {
    const legs = [
      { usedG: 100, printerId: 'whiskers', density: 1.213 },
      { usedG: 100, printerId: 'whiskers', density: 1.213 },
      { usedG: 100, printerId: 'luna', density: 1.213 },
      { usedG: 10, printerId: 'tom', density: 1.213 },
    ];
    const done = workOutLegs(record({ legs }), CATNIP, densityOf);
    expect(done.legs).toEqual([]);
    expect(done.realFrom).toEqual(['whiskers']);
    expect(done.realG).toBeCloseTo(317.14, 1);
  });
});

describe('sawUsed', () => {
  it('takes a weight set by hand on the shelf as it is, up or down', () => {
    for (const usedG of [1100, 900]) {
      const seen = sawUsed(used(record(), 1000), usedG, { mayUse: 'none', at: at('14:00') });
      expect(spoolLeft(seen, spool(3000, 3000 - usedG), densityOf)).toEqual({
        leftG: 3000 - usedG,
        realG: usedG,
        correction: null,
      });
      expect(seen.notPrintedG).toBe(usedG - 1000);
    }
  });

  it('takes a used weight that went down during a print as set by hand', () => {
    const seen = sawUsed(used(record(), 1000), 990, { mayUse: 'any', at: at('14:00') });
    expect(seen).toMatchObject({ pointUsedG: 990, realG: 990, notPrintedG: -10 });
  });

  it('counts filament loaded on an idle printer as use, and a larger rise as set by hand', () => {
    const before = used(record(), 1000);
    const loaded = sawUsed(before, 1003, { mayUse: 'little', at: at('14:00') });
    expect(loaded).toEqual({ ...before, seenUsedG: 1003 });
    const weighed = sawUsed(before, 1010, { mayUse: 'little', at: at('14:00') });
    expect(weighed).toMatchObject({ pointUsedG: 1010, realG: 1010, notPrintedG: 10 });
  });

  it('overlooks a rounding difference', () => {
    const before = used(record(), 1000);
    expect(sawUsed(before, 999.98, { mayUse: 'none', at: at('14:00') })).toBe(before);
  });

  it('finishes a write Spoolman took, keeps one it did not and drops one overtaken', () => {
    const writing = { ...used(record(), 1000), write: { fromG: 1000, toG: 1035.45 } };
    const none = { mayUse: 'any', at: at('14:00') } as const;
    const finished = sawUsed(writing, 1035.45, none);
    expect(finished).toMatchObject({ write: null, pointUsedG: 1035.45, realG: 1035.45 });
    expect(finished.notPrintedG).toBeCloseTo(35.45, 5);
    expect(sawUsed(finished, 1035.45, none)).toBe(finished);
    expect(sawUsed(writing, 1000, none)).toBe(writing);
    const other = sawUsed(writing, 800, none);
    expect(other).toMatchObject({ write: null, pointUsedG: 800, realG: 800, notPrintedG: -200 });
  });
});

describe('a write Spoolman took unheard, with use after it', () => {
  it('is told from the use, up or down', () => {
    const any = { mayUse: 'any', at: at('14:00') } as const;
    const up = { ...used(record(), 1000), write: { fromG: 1000, toG: 1035 } };
    expect(sawUsed(up, 1135, any)).toMatchObject({
      write: null,
      pointUsedG: 1035,
      realG: 1035,
      seenUsedG: 1135,
      notPrintedG: 35,
    });
    // Below the weight written, Spoolman never took it.
    expect(sawUsed(up, 1020, any)).toMatchObject({ seenUsedG: 1020, notPrintedG: 0 });
    const down = { ...used(record(), 1000), write: { fromG: 1000, toG: 960 } };
    expect(sawUsed(down, 990, any)).toMatchObject({
      pointUsedG: 960,
      realG: 960,
      seenUsedG: 990,
      notPrintedG: -40,
    });
  });
});

describe('the share a printer takes', () => {
  it('is left out when it cannot explain the difference, as after a new density in Spoolman', () => {
    // 1000 g counted at 1.213, then the density in Spoolman became 1.27.
    const settled = workOutLegs(
      closeLeg(used(record(), 1000), 1000, at('13:00')),
      CATNIP,
      densityOf,
    );
    const left = spoolLeft({ ...settled, density: 1.27 }, spool(3000, 2000), densityOf);
    expect(left.leftG).toBeCloseTo(1964.55, 1);
    expect(left.correction).toEqual({ printerId: null, share: null });
  });
});

describe('setByHand', () => {
  it('forgets what the printers added before', () => {
    const before = record({
      seenUsedG: 500,
      realG: 510,
      pointUsedG: 480,
      realFrom: ['tom'],
      legs: [{ usedG: 480, printerId: 'tom', density: 1.213 }],
      notPrintedG: 4,
    });
    expect(setByHand(before, 450, at('15:00'))).toMatchObject({
      seenUsedG: 450,
      pointUsedG: 450,
      realG: 450,
      realFrom: [],
      legs: [],
      notPrintedG: -46,
      pointAt: at('15:00'),
    });
  });
});
