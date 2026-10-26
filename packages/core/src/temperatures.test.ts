import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import type { PrinterSnapshot } from './printer.ts';
import { TemperatureHistory } from './temperatures.ts';

const START = Date.parse('2026-10-27T10:00:00Z');

function at(seconds: number): Date {
  return new Date(START + seconds * 1000);
}

function snapshot(bed: number, target = 60, mcu: number | null = null): PrinterSnapshot {
  return {
    ...emptySnapshot('online'),
    klippy: 'ready',
    heaters: [{ id: 'heater_bed', kind: 'bed', temperature: bed, target, power: 0.5, maxPower: 1 }],
    sensors:
      mcu === null ? [] : [{ id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature: mcu }],
  };
}

describe('TemperatureHistory', () => {
  it('keeps the latest reading of each slot on a regular grid', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(20));
    history.record(at(2), snapshot(21.04));
    history.record(at(5), snapshot(22));
    const view = history.read(at(5), 3600);
    expect(view.intervalS).toBe(5);
    expect(view.from).toEqual(at(0));
    expect(view.series).toEqual([
      {
        id: 'heater_bed',
        kind: 'bed',
        temperatures: [21, 22],
        targets: [60, 60],
        powers: [0.5, 0.5],
      },
    ]);
  });

  it('holds the last reading while a connected printer reports nothing new', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(20));
    history.record(at(15), snapshot(23));
    expect(history.read(at(25), 3600).series[0]?.temperatures).toEqual([20, 20, 20, 23, 23, 23]);
  });

  it('leaves a gap while the printer is away', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(20));
    history.stopHolding();
    history.record(at(15), snapshot(23));
    history.stopHolding();
    expect(history.read(at(25), 3600).series[0]?.temperatures).toEqual([
      20,
      null,
      null,
      23,
      null,
      null,
    ]);
  });

  it('marks sensors without targets and powers', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(20, 0, 41.26));
    expect(history.read(at(0), 3600).series[1]).toEqual({
      id: 'temperature_sensor mcu_temp',
      kind: 'mcu',
      temperatures: [41.3],
      targets: null,
      powers: null,
    });
  });

  it('forgets readings older than it keeps and answers only the window asked for', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 20 });
    for (let s = 0; s <= 60; s += 5) history.record(at(s), snapshot(s));
    expect(history.read(at(60), 3600).series[0]?.temperatures).toEqual([45, 50, 55, 60]);
    expect(history.read(at(60), 10).series[0]?.temperatures).toEqual([55, 60]);
  });

  it('holds a bounded amount however long it runs, and answers the same', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 60 });
    // Twelve slots kept: a bed (temperature, target, power), an MCU sensor, and the gap marks.
    for (let s = 0; s <= 6 * 3600; s += 5) {
      if (s === 3600) history.klipperDown(at(s));
      else history.record(at(s), snapshot(s % 100, 60, 40));
    }
    expect(history.footprint()).toEqual({ tracks: 2, values: 12 * 3 + 12 + 12 });
    const view = history.read(at(6 * 3600), 3600);
    expect(view.from).toEqual(at(6 * 3600 - 55));
    expect(view.series.map((series) => series.id)).toEqual([
      'heater_bed',
      'temperature_sensor mcu_temp',
    ]);
    expect(view.series[0]?.temperatures).toEqual([45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 0]);
    expect(view.series[1]?.temperatures).toEqual(Array.from({ length: 12 }, () => 40));
    // A sensor that stops reporting is forgotten once its readings fall out of the window.
    for (let s = 6 * 3600 + 5; s <= 6 * 3600 + 120; s += 5) history.record(at(s), snapshot(20));
    history.stopHolding();
    history.read(at(6 * 3600 + 150), 3600);
    expect(history.footprint()).toEqual({ tracks: 1, values: 12 * 3 + 12 });
  });

  it('answers nothing for a printer that never reported', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    expect(history.read(at(7), 3600)).toEqual({ intervalS: 5, from: at(5), series: [] });
  });

  it('fills empty slots from a backfill that ends now, without overwriting live readings', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(20), snapshot(30));
    // One sample per second from 0 s to 20 s, newest last.
    const temperatures = Array.from({ length: 21 }, (_, i) => 10 + i);
    history.backfill(at(20), 1, [
      {
        id: 'heater_bed',
        kind: 'bed',
        temperatures,
        targets: temperatures.map(() => 60),
        powers: temperatures.map(() => 1),
      },
      {
        id: 'temperature_sensor chamber',
        kind: 'sensor',
        temperatures,
        targets: null,
        powers: null,
      },
    ]);
    const view = history.read(at(20), 3600);
    expect(view.from).toEqual(at(0));
    expect(view.series[0]?.temperatures).toEqual([14, 19, 24, 29, 30]);
    expect(view.series[0]?.powers).toEqual([1, 1, 1, 1, 0.5]);
    expect(view.series[1]).toMatchObject({ id: 'temperature_sensor chamber', kind: 'sensor' });
    expect(view.series[1]?.temperatures).toEqual([14, 19, 24, 29, 30]);
  });

  it('keeps a Klipper shutdown it saw as a gap that a backfill does not paint over', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(250));
    history.record(at(55), snapshot(251));
    // Thermal runaway at 60 s; the printer is restarted three minutes later.
    for (let s = 60; s < 240; s += 2) history.klipperDown(at(s));
    history.record(at(240), snapshot(40));
    // The printer's own store repeats the last value while Klipper is down, one sample a second.
    const temperatures = Array.from({ length: 241 }, (_, i) => (i < 60 ? 250 : i < 240 ? 251 : 40));
    history.backfill(at(240), 1, [
      {
        id: 'heater_bed',
        kind: 'bed',
        temperatures,
        targets: temperatures.map(() => 60),
        powers: temperatures.map(() => 0.5),
      },
    ]);
    const values = history.read(at(240), 3600).series[0]?.temperatures ?? [];
    expect(values.slice(0, 12)).toEqual([
      250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 251,
    ]);
    expect(values.slice(12, 48)).toEqual(Array.from({ length: 36 }, () => null));
    expect(values.slice(48)).toEqual([40]);
  });

  it('lets a backfill fill a stretch the manager did not see', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 3600 });
    history.record(at(0), snapshot(20));
    history.stopHolding();
    history.record(at(20), snapshot(30));
    history.backfill(at(20), 5, [
      {
        id: 'heater_bed',
        kind: 'bed',
        temperatures: [20, 24, 26, 28, 30],
        targets: null,
        powers: null,
      },
    ]);
    expect(history.read(at(20), 3600).series[0]?.temperatures).toEqual([20, 24, 26, 28, 30]);
  });

  it('ignores backfilled samples from the future or older than it keeps', () => {
    const history = new TemperatureHistory({ intervalS: 5, keepS: 10 });
    history.backfill(at(100), 5, [
      { id: 'extruder', kind: 'extruder', temperatures: [1, 2, 3, 4], targets: null, powers: null },
    ]);
    expect(history.read(at(100), 3600).series[0]?.temperatures).toEqual([3, 4]);
  });
});
