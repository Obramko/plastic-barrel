import { describe, expect, it } from 'vitest';
import {
  type BedMeasurement,
  deviationScale,
  isEmpty,
  pointsPath,
  recordedLimits,
  shapeHistory,
  timeAxis,
} from './bedChart.ts';

function run(overrides: Partial<BedMeasurement>): BedMeasurement {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    kind: 'controlled',
    outcome: 'done',
    trigger: 'automatic',
    startedAt: '2026-09-01T10:00:00.000Z',
    durationS: 600,
    bedTemperatureC: 60,
    nozzleTemperatureC: null,
    deviationMm: 0.2,
    limitMm: 0.5,
    error: null,
    ...overrides,
  };
}

describe('shaping the history', () => {
  // The server sends the newest first.
  const items = [
    run({ id: 'c3', startedAt: '2026-10-20T10:00:00.000Z', deviationMm: 0.67 }),
    run({
      id: 'q2',
      kind: 'quick',
      startedAt: '2026-10-10T10:00:00.000Z',
      deviationMm: 0.3,
      limitMm: 1,
    }),
    run({
      id: 'f1',
      outcome: 'failed',
      startedAt: '2026-10-05T10:00:00.000Z',
      deviationMm: null,
      error: 'Homing failed',
    }),
    run({ id: 'c2', startedAt: '2026-09-15T10:00:00.000Z', deviationMm: 0.19 }),
    run({
      id: 'q1',
      kind: 'quick',
      startedAt: '2026-09-10T10:00:00.000Z',
      deviationMm: 0.15,
      limitMm: 1,
    }),
    run({
      id: 'i1',
      kind: 'quick',
      outcome: 'interrupted',
      startedAt: '2026-09-02T10:00:00.000Z',
      deviationMm: null,
    }),
  ];

  it('splits finished measurements into the two series, oldest first', () => {
    const history = shapeHistory(items);
    expect(history.controlled.map((point) => point.id)).toEqual(['c2', 'c3']);
    expect(history.quick.map((point) => point.id)).toEqual(['q1', 'q2']);
    expect(history.controlled[0]?.atMs).toBe(Date.parse('2026-09-15T10:00:00.000Z'));
  });

  it('marks a point over its own limit', () => {
    const history = shapeHistory(items);
    expect(history.controlled.map((point) => point.over)).toEqual([false, true]);
    expect(history.quick.map((point) => point.over)).toEqual([false, false]);
  });

  it('lists failed and interrupted runs apart, newest first, and never as points', () => {
    const history = shapeHistory(items);
    expect(history.unfinished.map((one) => [one.id, one.outcome, one.error])).toEqual([
      ['f1', 'failed', 'Homing failed'],
      ['i1', 'interrupted', null],
    ]);
  });

  it('keeps every finished measurement for the table, newest first', () => {
    expect(shapeHistory(items).table.map((point) => point.id)).toEqual(['c3', 'q2', 'c2', 'q1']);
  });

  it('ignores a finished measurement that has no deviation', () => {
    const history = shapeHistory([run({ deviationMm: null })]);
    expect(isEmpty(history)).toBe(true);
  });

  it('is empty without a finished measurement, even with a failed run', () => {
    expect(isEmpty(shapeHistory([]))).toBe(true);
    expect(isEmpty(shapeHistory([run({ outcome: 'failed', deviationMm: null })]))).toBe(true);
    expect(isEmpty(shapeHistory([run({})]))).toBe(false);
  });
});

describe('deviation scale', () => {
  it('starts at zero and reaches above the highest value with at most five steps', () => {
    const scale = deviationScale([0.18, 0.3, 0.5, 1]);
    expect(scale.min).toBe(0);
    expect(scale.max).toBeGreaterThan(1);
    expect(scale.ticks[0]).toBe(0);
    expect(scale.ticks.length).toBeLessThanOrEqual(6);
    expect(scale.ticks.at(-1)).toBe(scale.max);
  });

  it('uses round steps', () => {
    expect(deviationScale([0.1, 0.5]).ticks).toEqual([0, 0.25, 0.5, 0.75]);
    expect(deviationScale([0.4]).ticks).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  });

  it('has a usable range when nothing is known', () => {
    const scale = deviationScale([]);
    expect(scale.max).toBeGreaterThan(0);
  });
});

describe('time axis', () => {
  it('spaces ticks evenly from the start to the end', () => {
    expect(timeAxis(0, 4000, 5)).toEqual([0, 1000, 2000, 3000, 4000]);
  });
});

describe('the controlled line', () => {
  it('joins the points with one path', () => {
    const points = shapeHistory([
      run({ id: 'b', startedAt: '2026-10-02T00:00:00.000Z' }),
      run({ id: 'a', startedAt: '2026-10-01T00:00:00.000Z' }),
    ]).controlled;
    const path = pointsPath(
      points,
      (ms) => (ms - Date.parse('2026-10-01T00:00:00.000Z')) / 86_400_000,
      (mm) => mm * 10,
    );
    expect(path).toBe('M0.0 2.0 L1.0 2.0');
  });

  it('is empty for no points', () => {
    expect(
      pointsPath(
        [],
        () => 0,
        () => 0,
      ),
    ).toBe('');
  });
});

describe('the limits a history recorded', () => {
  it('takes the newest recorded limit of each kind', () => {
    const history = shapeHistory([
      run({ id: 'c2', startedAt: '2026-10-20T10:00:00.000Z', limitMm: 0.4 }),
      run({ id: 'q1', kind: 'quick', startedAt: '2026-10-10T10:00:00.000Z', limitMm: 1 }),
      run({ id: 'c1', startedAt: '2026-09-15T10:00:00.000Z', limitMm: 0.5 }),
    ]);
    expect(recordedLimits(history)).toEqual({ controlled: 0.4, quick: 1 });
  });

  it('leaves out a kind that was never measured or never had a limit', () => {
    const history = shapeHistory([
      run({ id: 'c1', limitMm: null }),
      run({ id: 'c0', startedAt: '2026-08-01T10:00:00.000Z', limitMm: 0.5 }),
    ]);
    expect(recordedLimits(history)).toEqual({ controlled: 0.5 });
    expect(recordedLimits(shapeHistory([]))).toEqual({});
  });
});
