import { describe, expect, it } from 'vitest';
import {
  type Consumption,
  CURVE_START_MM,
  type CurvePoint,
  consumptionOf,
  likelyRunout,
  medianConsumption,
  nextCurvePoint,
  type RunoutCheck,
  runoutBias,
  runoutErrorG,
  runoutWidth,
  runoutWindow,
  slicerConsumption,
  spoolLengthMm,
  usedByTool,
} from './spool-runout.ts';

const point = (s: number, mm: number, tool: number | null = 0): CurvePoint => ({ s, mm, tool });

/** A steady print: 2 mm a second from t0 at 100 s of print time, 60 mm in. */
function steady(totalMm: number, rate = 2): CurvePoint[] {
  const points: CurvePoint[] = [];
  for (let mm = CURVE_START_MM; mm < totalMm; mm += rate * 60) {
    points.push(point(100 + (mm - CURVE_START_MM) / rate, mm));
  }
  points.push(point(100 + (totalMm - CURVE_START_MM) / rate, totalMm));
  return points;
}

describe('spoolLengthMm', () => {
  it('turns grams into millimetres of filament by density and diameter', () => {
    // 1.75 mm PLA at 1.24 g/cm³ weighs about 2.98 g a metre.
    expect(spoolLengthMm(100, 1.24, 1.75)).toBeCloseTo(33_532, -1);
  });

  it('counts nothing below zero grams', () => {
    expect(spoolLengthMm(-5, 1.24, 1.75)).toBe(0);
  });
});

describe('consumptionOf', () => {
  it('counts time from the first point and keeps the extrusion as the printer reports it', () => {
    const curve = consumptionOf([point(100, 61), point(160, 200), point(220, 400)], null);
    expect(curve).toEqual({
      points: [
        { s: 0, mm: 61 },
        { s: 60, mm: 200 },
        { s: 120, mm: 400 },
      ],
      totalMm: 400,
    });
  });

  it('leaves out a run whose record began late, as after the manager was down', () => {
    expect(consumptionOf([point(900, CURVE_START_MM * 2 + 1), point(960, 300)], null)).toBeNull();
  });

  it('never goes back on a retraction', () => {
    const curve = consumptionOf([point(0, 61), point(60, 100), point(120, 98)], null);
    expect(curve?.points.map((p) => p.mm)).toEqual([61, 100, 100]);
  });

  it('gives each tool what it extruded between one point and the next', () => {
    // Tool 0 prints to 200 mm, tool 1 takes over and prints 100 mm, tool 0 another 50.
    const points = [point(0, 61, 0), point(60, 200, 1), point(120, 300, 0), point(180, 350, 0)];
    expect(consumptionOf(points, 0)?.points.map((p) => p.mm)).toEqual([61, 200, 200, 250]);
    expect(consumptionOf(points, 1)?.points.map((p) => p.mm)).toEqual([0, 0, 100, 100]);
  });
});

describe('usedByTool', () => {
  it('adds what the active tool extruded since the last point', () => {
    const points = [point(0, 61, 0), point(60, 200, 1)];
    expect(usedByTool(points, 1, 260)).toBe(60);
    expect(usedByTool(points, 0, 260)).toBe(200);
    expect(usedByTool(points, null, 260)).toBe(260);
  });

  it('is all the extrusion before the first point', () => {
    expect(usedByTool([], 0, 30)).toBe(30);
  });
});

describe('nextCurvePoint', () => {
  const job = (printDurationS: number, filamentUsedMm: number) => ({
    state: 'printing' as const,
    printDurationS,
    filamentUsedMm,
  });

  it('starts once the extrusion passes the purge threshold', () => {
    expect(nextCurvePoint([], job(300, 30), 0)).toBeNull();
    expect(nextCurvePoint([], job(310, CURVE_START_MM), 0)).toEqual(point(310, CURVE_START_MM));
  });

  it('takes a point once a minute of printing, or at a change of tool', () => {
    const points = [point(310, 61, 0)];
    expect(nextCurvePoint(points, job(360, 150), 0)).toBeNull();
    expect(nextCurvePoint(points, job(370, 160), 0)).toEqual(point(370, 160, 0));
    expect(nextCurvePoint(points, job(320, 70), 1)).toEqual(point(320, 70, 1));
  });

  it('takes nothing while paused', () => {
    expect(nextCurvePoint([], { ...job(310, 100), state: 'paused' }, 0)).toBeNull();
  });
});

describe('medianConsumption', () => {
  it('takes the median time at each extrusion', () => {
    const curves = [2, 1, 4].map((rate) => consumptionOf(steady(1260, rate), null) as Consumption);
    const median = medianConsumption(curves);
    expect(median?.totalMm).toBe(1260);
    // The middle rate is 2 mm/s: 1200 mm after t0 take 600 s.
    expect(median?.points.at(-1)?.s).toBeCloseTo(600, 0);
  });

  it('is null without curves', () => {
    expect(medianConsumption([])).toBeNull();
  });
});

describe('runoutWindow', () => {
  const curve = consumptionOf(steady(10_060), null) as Consumption;
  const width = { share: 0.1, minMm: 0, fullMm: 4000 };

  it('is null when the spool lasts the whole plate, even at the low end', () => {
    expect(
      runoutWindow({ consumption: curve, usedMm: 0, elapsedS: 0, spoolMm: 12_000, width }),
    ).toBeNull();
  });

  it('gives the period from the curve, counted from where the print is now', () => {
    // At 2060 mm (1000 s after t0), 4000 mm left on the spool, ±400 mm: out at 5660 to 6460 mm.
    const window = runoutWindow({
      consumption: curve,
      usedMm: 2060,
      elapsedS: 1000,
      spoolMm: 4000,
      width,
    });
    expect(window).toEqual({ fromS: 1800, toS: 2200, untilEnd: false });
  });

  it('reaches the end of the plate when the high end is past it', () => {
    const window = runoutWindow({
      consumption: curve,
      usedMm: 9000,
      elapsedS: 4470,
      spoolMm: 1050,
      width: { share: 0.1, minMm: 0, fullMm: 1050 },
    });
    expect(window?.untilEnd).toBe(true);
    // The low end, 945 mm on, comes 472.5 s later; the plate ends at 5000 s.
    expect(window?.fromS).toBeCloseTo(472.5, 3);
    expect(window?.toS).toBeCloseTo(530, 3);
  });

  it('lets a flow multiplier over 100 % use the spool up sooner', () => {
    const window = runoutWindow({
      consumption: curve,
      usedMm: 2060,
      elapsedS: 1000,
      spoolMm: 4400,
      width: { share: 0, minMm: 0, fullMm: 0 },
      extrudeFactor: 1.1,
    });
    // 4400 mm of real filament is 4000 mm of the file's at 110 %.
    expect(window?.fromS).toBeCloseTo(2000, 6);
  });

  it('places a tool that waits on the curve by the print time', () => {
    // Tool 1 extrudes nothing until 600 s, then 1 mm/s.
    const waiting: Consumption = {
      points: [
        { s: 0, mm: 0 },
        { s: 600, mm: 0 },
        { s: 1600, mm: 1000 },
      ],
      totalMm: 1000,
    };
    const window = runoutWindow({
      consumption: waiting,
      usedMm: 0,
      elapsedS: 300,
      spoolMm: 500,
      width: { share: 0, minMm: 0, fullMm: 0 },
    });
    expect(window).toEqual({ fromS: 800, toS: 800, untilEnd: false });
  });

  it('sizes the period by the whole spool, so a spool near its end keeps a wide period', () => {
    // A spool of 40 000 mm with 1000 mm left by Spoolman, ±10 % of the whole: from now to 5000 mm on.
    const window = runoutWindow({
      consumption: curve,
      usedMm: 2060,
      elapsedS: 1000,
      spoolMm: 1000,
      width: { share: 0.1, minMm: 0, fullMm: 40_000 },
    });
    expect(window).toEqual({ fromS: 0, toS: 2500, untilEnd: false });
  });

  it('still gives a period when Spoolman says the spool is empty', () => {
    const window = runoutWindow({
      consumption: curve,
      usedMm: 2060,
      elapsedS: 1000,
      spoolMm: 0,
      width: { share: 0.05, minMm: 0, fullMm: 40_000 },
    });
    expect(window).toEqual({ fromS: 0, toS: 1000, untilEnd: false });
  });

  it('takes the stated minimum width when the share gives less', () => {
    const window = runoutWindow({
      consumption: curve,
      usedMm: 2060,
      elapsedS: 1000,
      spoolMm: 4000,
      width: { share: 0.01, minMm: 1000, fullMm: 4000 },
    });
    expect(window).toEqual({ fromS: 1500, toS: 2500, untilEnd: false });
  });
});

describe('slicerConsumption', () => {
  it('spreads the slicer filament evenly over the print time', () => {
    expect(slicerConsumption(3000, 1500)).toEqual({
      points: [
        { s: 0, mm: 0 },
        { s: 1500, mm: 3000 },
      ],
      totalMm: 3000,
    });
  });
});

describe('runoutWidth', () => {
  /** A runout `missMm` past (or short of) what Spoolman's length left foretold, on a 100 000 mm spool. */
  const check = (filamentId: string | null, material: string, missMm: number): RunoutCheck => ({
    filamentId,
    material,
    fromMm: 1000,
    leftMm: 10_000,
    fullMm: 100_000,
    runoutMm: 1000 + 10_000 + missMm,
  });

  it('falls back to the default share of the whole spool with fewer than three runouts', () => {
    expect(runoutWidth([check('7', 'PLA', 4000)], { filamentId: '7', material: 'PLA' })).toEqual({
      share: 0.05,
      basis: 'default',
      checks: 0,
    });
  });

  it('takes the largest miss of the same filament as a share of the whole spool', () => {
    const checks = [check('7', 'PLA', 4000), check('7', 'PLA', -2000), check('7', 'PLA', 500)];
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' })).toEqual({
      share: expect.closeTo(0.04, 6),
      basis: 'filament',
      checks: 3,
    });
  });

  it('counts a spool Spoolman called empty that ran on', () => {
    const empty: RunoutCheck = { ...check('7', 'PLA', 0), leftMm: 0, runoutMm: 1000 + 3200 };
    const checks = [empty, check('7', 'PLA', 100), check('7', 'PLA', 200)];
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' }).share).toBeCloseTo(0.032, 6);
  });

  it('takes the material when the filament has too few', () => {
    const checks = [check('7', 'PLA', 100), check('8', 'pla', 200), check('9', 'PLA', -100)];
    expect(runoutWidth(checks, { filamentId: '5', material: 'PLA' })).toEqual({
      share: 0.01,
      basis: 'material',
      checks: 3,
    });
  });

  it('leaves out an older check that lacks the whole spool', () => {
    // Measured against the length left, a spool swapped unnoticed could miss by many times it.
    const older: RunoutCheck = {
      filamentId: '7',
      material: 'PLA',
      fromMm: 1000,
      leftMm: 10_000,
      runoutMm: 1000 + 40_000,
    };
    const checks = [check('7', 'PLA', 4000), older, older, check('7', 'PLA', 500)];
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' })).toEqual({
      share: 0.05,
      basis: 'default',
      checks: 0,
    });
  });

  it('drops a runout whose miss shows another spool ran out than the one predicted', () => {
    // A fresh spool loaded unnoticed: 40 % of the spool more than Spoolman said.
    const checks = [
      check('7', 'PLA', 40_000),
      check('7', 'PLA', 4000),
      check('7', 'PLA', -2000),
      check('7', 'PLA', 500),
    ];
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' })).toEqual({
      share: expect.closeTo(0.04, 6),
      basis: 'filament',
      checks: 3,
    });
  });

  it('keeps a miss right at the widest width', () => {
    const checks = [check('7', 'PLA', 25_000), check('7', 'PLA', 100), check('7', 'PLA', 200)];
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' }).share).toBeCloseTo(0.25, 6);
  });

  it('takes the largest miss of up to four runouts', () => {
    const misses = [20_000, 4000, 3000, 2000];
    const checks = misses.map((miss) => check('7', 'PLA', miss));
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' }).share).toBeCloseTo(0.2, 6);
  });

  it('leaves the single largest miss out from five runouts on', () => {
    const misses = [20_000, 4000, -3000, 2000, 1000];
    const checks = misses.map((miss) => check('7', 'PLA', miss));
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' })).toEqual({
      share: expect.closeTo(0.04, 6),
      basis: 'filament',
      checks: 5,
    });
  });

  it('still widens for two runouts that both missed by much', () => {
    const misses = [20_000, 15_000, 3000, 2000, 1000];
    const checks = misses.map((miss) => check('7', 'PLA', miss));
    expect(runoutWidth(checks, { filamentId: '7', material: 'PLA' }).share).toBeCloseTo(0.15, 6);
  });
});

describe('a 3 kg PETG spool whose history holds spools swapped unnoticed', () => {
  // The runouts of the scratching-post PETG, newest first: one that knows the whole spool, three
  // older ones that do not, two of them from spools swapped without telling the farm.
  const petg = { filamentId: '12', material: 'PETG' };
  const checks: RunoutCheck[] = [
    { ...petg, fromMm: 60.1, leftMm: 0, fullMm: 1_080_129.5, runoutMm: 8625.5 },
    { ...petg, fromMm: 60.2, leftMm: 9126, runoutMm: 35_949.8 },
    { ...petg, fromMm: 15_868.6, leftMm: 29_066, runoutMm: 87_537.8 },
    { ...petg, fromMm: 60.2, leftMm: 15_715.2, runoutMm: 17_834.5 },
  ];
  const fullMm = 1_028_240;
  const mmPerG = fullMm / 3000;

  it('takes the default width, with only one runout that counts', () => {
    expect(runoutWidth(checks, petg)).toEqual({ share: 0.05, basis: 'default', checks: 0 });
    expect(runoutErrorG(checks, petg, 3000)).toBeCloseTo(150, 6);
  });

  it('gives no warning for a plate of 60 g with 240 g left', () => {
    const window = runoutWindow({
      consumption: slicerConsumption(60 * mmPerG, 4 * 3600),
      usedMm: 0,
      elapsedS: 0,
      spoolMm: 240 * mmPerG,
      width: { share: runoutWidth(checks, petg).share, minMm: 10 * mmPerG, fullMm },
    });
    expect(window).toBeNull();
  });
});

describe('runoutErrorG', () => {
  const check = (missMm: number): RunoutCheck => ({
    filamentId: '7',
    material: 'PLA',
    fromMm: 1000,
    leftMm: 10_000,
    fullMm: 100_000,
    runoutMm: 1000 + 10_000 + missMm,
  });
  const spool = { filamentId: '7', material: 'PLA' };

  it('is the default share of the whole spool without enough runouts', () => {
    expect(runoutErrorG([], spool, 1000)).toBeCloseTo(50, 6);
  });

  it('is the share history gives of the whole spool', () => {
    expect(runoutErrorG([check(3000), check(100), check(200)], spool, 3000)).toBeCloseTo(90, 6);
  });

  it('is never less than Spoolman counts in whole grams', () => {
    expect(runoutErrorG([], spool, 100)).toBe(10);
  });
});

describe('likelyRunout', () => {
  const plate = slicerConsumption(10_000, 5000);
  const at = (spoolMm: number, bias: number, extra: { extrudeFactor?: number } = {}) =>
    likelyRunout({
      consumption: plate,
      usedMm: 2000,
      elapsedS: 1000,
      spoolMm,
      fullMm: 100_000,
      bias,
      ...extra,
    });

  it('moves the end of the spool by the usual miss', () => {
    // 4000 mm left at 2 mm a second; a spool that gives 1 % of the whole less has 3000.
    expect(at(4000, 0)).toBe(2000);
    expect(at(4000, -0.01)).toBe(1500);
  });

  it('says nothing of a spool that lasts, and warns when only the usual miss cuts it short', () => {
    expect(at(8500, 0)).toBeNull();
    expect(at(8500, -0.01)).toBe(3750);
    // One that gives more than Spoolman says lasts though its weight says no.
    expect(at(7500, 0.01)).toBeNull();
  });

  it('is now for a spool that should be empty already', () => {
    expect(at(500, -0.01)).toBe(0);
  });

  it('counts the flow the printer is set to', () => {
    expect(at(4000, 0, { extrudeFactor: 2 })).toBe(1000);
  });
});

describe('runoutBias', () => {
  /** A runout that gave `share` of a 1000 mm spool more than predicted. */
  const missed = (share: number, filamentId = '7'): RunoutCheck => ({
    filamentId,
    material: 'PLA',
    fromMm: 0,
    leftMm: 500,
    fullMm: 1000,
    runoutMm: 500 + share * 1000,
  });
  const spool = { filamentId: '7', material: 'PLA' };

  it('is the median of the misses with their sign', () => {
    expect(runoutBias([missed(-0.03), missed(0.01), missed(-0.02)], spool)).toBeCloseTo(-0.02, 6);
    expect(
      runoutBias([missed(-0.03), missed(0.01), missed(-0.02), missed(-0.01)], spool),
    ).toBeCloseTo(-0.015, 6);
  });

  it('is nothing with fewer than three, and falls back to the material as the width does', () => {
    expect(runoutBias([missed(-0.03), missed(-0.02)], spool)).toBe(0);
    const others = [missed(-0.03, '8'), missed(-0.02, '8'), missed(-0.04, '9')];
    expect(runoutBias(others, spool)).toBeCloseTo(-0.03, 6);
  });
});
