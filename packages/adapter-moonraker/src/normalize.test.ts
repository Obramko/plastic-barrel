import { describe, expect, it } from 'vitest';
import { capabilitiesFrom, mergeStatus, toSnapshot } from './normalize.ts';

const meta = {
  connection: 'online' as const,
  klippy: 'ready' as const,
  stateMessage: null,
  heaterMaxPower: {},
  estimatedTotalS: null,
};

describe('mergeStatus', () => {
  it('keeps fields that a partial update does not mention', () => {
    const state = {
      heater_bed: { temperature: 22, target: 0, power: 0 },
      print_stats: { state: 'printing' },
    };
    expect(mergeStatus(state, { heater_bed: { target: 60 } })).toEqual({
      heater_bed: { temperature: 22, target: 60, power: 0 },
      print_stats: { state: 'printing' },
    });
  });

  it('does not mutate its input', () => {
    const state = { heater_bed: { target: 0 } };
    mergeStatus(state, { heater_bed: { target: 60 } });
    expect(state.heater_bed.target).toBe(0);
  });
});

describe('toSnapshot', () => {
  it('maps the job from print_stats and virtual_sdcard', () => {
    const snapshot = toSnapshot(
      {
        print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode', print_duration: 600 },
        virtual_sdcard: { progress: 0.25 },
      },
      { ...meta, estimatedTotalS: 3600 },
    );
    expect(snapshot.job).toEqual({
      state: 'printing',
      filename: 'cat-wand-handle.gcode',
      progress: 0.25,
      printDurationS: 600,
      estimatedTotalS: 3600,
    });
  });

  it('treats an empty filename and unknown states as idle', () => {
    const snapshot = toSnapshot({ print_stats: { state: 'purring', filename: '' } }, meta);
    expect(snapshot.job.state).toBe('standby');
    expect(snapshot.job.filename).toBeNull();
  });

  it('finds both zones of a two-zone bed and normalises power', () => {
    const snapshot = toSnapshot(
      {
        heater_bed: { temperature: 50, target: 60, power: 0.5 },
        'heater_generic heater_bed_outer': { temperature: 45, target: 60, power: 0.3 },
        extruder: { temperature: 25, target: 0, power: 0 },
        'heater_generic chamber': { temperature: 30, target: 0, power: 0 },
      },
      { ...meta, heaterMaxPower: { heater_bed: 0.5 } },
    );
    expect(snapshot.heaters).toEqual([
      { id: 'heater_bed', kind: 'bed', temperature: 50, target: 60, power: 1, maxPower: 0.5 },
      {
        id: 'heater_generic heater_bed_outer',
        kind: 'bed',
        temperature: 45,
        target: 60,
        power: 0.3,
        maxPower: null,
      },
      { id: 'extruder', kind: 'extruder', temperature: 25, target: 0, power: 0, maxPower: null },
      {
        id: 'heater_generic chamber',
        kind: 'other',
        temperature: 30,
        target: 0,
        power: 0,
        maxPower: null,
      },
    ]);
  });
});

describe('capabilitiesFrom', () => {
  it('maps objects, components and config sections', () => {
    const capabilities = capabilitiesFrom(
      [
        'heater_bed',
        'exclude_object',
        'filament_switch_sensor runout',
        'filament_motion_sensor tangle',
      ],
      ['webcam', 'spoolman'],
      ['respond'],
    );
    expect([...capabilities].sort()).toEqual([
      'console_respond',
      'exclude_object',
      'filament_motion_sensor',
      'filament_sensor',
      'heater_power',
      'spoolman',
      'status',
      'webcams',
    ]);
  });

  it('reports only status for a bare printer', () => {
    expect([...capabilitiesFrom([], [], [])]).toEqual(['status']);
  });
});
