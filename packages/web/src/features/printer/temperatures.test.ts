import { describe, expect, it } from 'vitest';
import {
  linePath,
  summarise,
  type TemperatureSeries,
  temperatureScale,
  timeTicks,
} from './temperatures.ts';

function heater(temperatures: Array<number | null>, target = 60): TemperatureSeries {
  return {
    id: 'heater_bed',
    kind: 'bed',
    temperatures,
    targets: temperatures.map(() => target),
    powers: temperatures.map(() => 0.5),
  };
}

describe('summarise', () => {
  it('gives the latest value, the target and the range', () => {
    expect(summarise(heater([20, 58, 61, null]))).toEqual({
      now: 61,
      target: 60,
      lowest: 20,
      highest: 61,
    });
  });

  it('knows nothing about a series without values and no target for a sensor', () => {
    expect(
      summarise({ id: 'mcu', kind: 'mcu', temperatures: [null], targets: null, powers: null }),
    ).toEqual({ now: null, target: null, lowest: null, highest: null });
  });
});

describe('temperatureScale', () => {
  it('runs from zero to a round number above the highest value or target', () => {
    expect(temperatureScale([heater([20, 58], 60)])).toEqual({
      min: 0,
      max: 75,
      ticks: [0, 25, 50, 75],
    });
  });

  it('takes larger steps for a hot nozzle and ignores a target of 0', () => {
    const nozzle: TemperatureSeries = { ...heater([240]), id: 'extruder', kind: 'extruder' };
    expect(temperatureScale([heater([22], 0), nozzle]).ticks).toEqual([0, 50, 100, 150, 200, 250]);
  });

  it('goes below zero for a sensor in the cold and has a default without values', () => {
    const outside: TemperatureSeries = {
      id: 'temperature_sensor shed',
      kind: 'sensor',
      temperatures: [-5, 25],
      targets: null,
      powers: null,
    };
    expect(temperatureScale([outside])).toEqual({ min: -10, max: 30, ticks: [-10, 0, 10, 20, 30] });
    expect(temperatureScale([]).ticks).toEqual([0, 10, 20, 30, 40, 50]);
  });
});

describe('linePath', () => {
  it('breaks the line at missing values and, for targets, at zero', () => {
    const x = (index: number) => index * 10;
    const y = (value: number) => 100 - value;
    expect(linePath([10, 20, null, 30, 40], x, y)).toBe(
      'M0.0 90.0 L10.0 80.0 M30.0 70.0 L40.0 60.0',
    );
    expect(linePath([60, 60, 0, 0, 60], x, y, true)).toBe('M0.0 40.0 L10.0 40.0 M40.0 40.0');
  });
});

describe('timeTicks', () => {
  it('puts ticks on whole multiples of the step', () => {
    const start = Date.parse('2026-10-27T10:03:00Z');
    const end = Date.parse('2026-10-27T10:33:00Z');
    expect(timeTicks(start, end, 10).map((tick) => new Date(tick).toISOString())).toEqual([
      '2026-10-27T10:10:00.000Z',
      '2026-10-27T10:20:00.000Z',
      '2026-10-27T10:30:00.000Z',
    ]);
  });
});
