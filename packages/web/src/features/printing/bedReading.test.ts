import type { HeaterReading } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { printer } from '../../test/fixtures.ts';
import { bedReading } from './useOpenRuns.ts';

const zone = (id: string, temperature: number, target: number): HeaterReading => ({
  id,
  kind: 'bed',
  temperature,
  target,
  power: null,
  maxPower: null,
});

const nozzle: HeaterReading = { ...zone('extruder', 24, 0), kind: 'extruder' };

const withHeaters = (heaters: HeaterReading[]) => {
  const base = printer();
  return printer({ snapshot: { ...base.snapshot, heaters } });
};

describe('the bed reading of a start', () => {
  it('is the bed’s temperature and target, in whole degrees', () => {
    expect(bedReading(withHeaters([nozzle, zone('heater_bed', 47.6, 60)]))).toEqual({
      now: 48,
      target: 60,
    });
  });

  it('is the zone that heats when the other zone of a two-zone bed is off', () => {
    const bed = withHeaters([zone('heater_bed', 63, 0), zone('heater_bed_outer', 68, 70)]);
    expect(bedReading(bed)).toEqual({ now: 68, target: 70 });
  });

  it('is the zone furthest from its target when both zones heat', () => {
    const bed = withHeaters([zone('heater_bed', 66, 70), zone('heater_bed_outer', 41, 70)]);
    expect(bedReading(bed)).toEqual({ now: 41, target: 70 });
  });

  it('is nothing while no zone heats, so no target of 0 shows', () => {
    expect(bedReading(withHeaters([zone('heater_bed', 63, 0)]))).toBeNull();
  });

  it('is nothing without a bed', () => {
    expect(bedReading(withHeaters([nozzle]))).toBeNull();
  });
});
