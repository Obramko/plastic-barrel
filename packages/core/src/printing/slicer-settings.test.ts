import { describe, expect, it } from 'vitest';
import {
  describeSlicerSettings,
  type SlicerSettings,
  splitSettingsList,
} from './slicer-settings.ts';

function settings(values: Record<string, string>): SlicerSettings {
  return { slicer: { name: 'OrcaSlicer', version: '2.4.1' }, values, cut: [] };
}

describe('splitSettingsList', () => {
  it('splits on semicolons and keeps quoted items whole', () => {
    expect(splitSettingsList('"brim_type;sparse_infill_density";;print_host')).toEqual([
      'brim_type;sparse_infill_density',
      '',
      'print_host',
    ]);
  });

  it('reads the escapes inside quotes', () => {
    expect(splitSettingsList('"Cat \\"Tabby\\" PLA";"back\\\\slash"')).toEqual([
      'Cat "Tabby" PLA',
      'back\\slash',
    ]);
  });

  it('gives nothing for an empty value', () => {
    expect(splitSettingsList('')).toEqual([]);
  });
});

describe('describeSlicerSettings', () => {
  it('names the profiles and splits the groups into print, slots and printer', () => {
    const described = describeSlicerSettings(
      settings({
        print_settings_id: '0.20mm Standard @Cat Tower - Whiskers',
        filament_settings_id: '"Cat PLA Black";"Cat PLA Pink @Cat Tower"',
        printer_settings_id: 'Cat Tower 0.4 nozzle - Whiskers',
        inherits_group:
          '"0.20mm Standard @Cat Tower";"Generic PLA @System";"Generic PLA @System";"Cat Tower 0.4 nozzle"',
        different_settings_to_system:
          '"brim_type;sparse_infill_density";;"nozzle_temperature;filament_retraction_length";print_host',
      }),
    );
    expect(described.profiles).toEqual({
      print: { name: '0.20mm Standard @Cat Tower - Whiskers', base: '0.20mm Standard @Cat Tower' },
      filaments: [
        { name: 'Cat PLA Black', base: 'Generic PLA @System' },
        { name: 'Cat PLA Pink @Cat Tower', base: 'Generic PLA @System' },
      ],
      printer: { name: 'Cat Tower 0.4 nozzle - Whiskers', base: 'Cat Tower 0.4 nozzle' },
    });
    expect(described.changedFromBase).toEqual({
      print: ['brim_type', 'sparse_infill_density'],
      filaments: [[], ['nozzle_temperature', 'filament_retraction_length']],
      printer: ['print_host'],
      ungrouped: [],
    });
  });

  it('reads groups quoted as a list of one filament', () => {
    const described = describeSlicerSettings(
      settings({
        filament_settings_id: '"Cat PLA Black @Cat Tower"',
        inherits_group: '"0.20mm Standard @Cat Tower";"Generic PLA @System";"Cat Tower 0.4 nozzle"',
        different_settings_to_system:
          '"brim_type;filename_format;sparse_infill_density";"filament_retraction_length;nozzle_temperature";"print_host;z_hop_types"',
      }),
    );
    expect(described.profiles.filaments).toEqual([
      { name: 'Cat PLA Black @Cat Tower', base: 'Generic PLA @System' },
    ]);
    expect(described.changedFromBase).toEqual({
      print: ['brim_type', 'filename_format', 'sparse_infill_density'],
      filaments: [['filament_retraction_length', 'nozzle_temperature']],
      printer: ['print_host', 'z_hop_types'],
      ungrouped: [],
    });
  });

  it('keeps one filament and lists the keys without groups when the groups are not quoted', () => {
    // OrcaSlicer before 2.5 does not quote a group that holds `;` in the gcode, so the boundaries
    // between the groups are lost: every key looks like a group of its own.
    const described = describeSlicerSettings(
      settings({
        filament_settings_id: '"Cat PLA Black @Cat Tower"',
        inherits_group: '"0.20mm Standard @Cat Tower";"Generic PLA @System";"Cat Tower 0.4 nozzle"',
        different_settings_to_system:
          'brim_type;counterbore_hole_bridging;sparse_infill_density;filament_retraction_length;nozzle_temperature;print_host;printhost_apikey',
      }),
    );
    expect(described.profiles.filaments).toEqual([
      { name: 'Cat PLA Black @Cat Tower', base: 'Generic PLA @System' },
    ]);
    expect(described.changedFromBase).toEqual({
      print: [],
      filaments: [[]],
      printer: [],
      ungrouped: [
        'brim_type',
        'counterbore_hole_bridging',
        'sparse_infill_density',
        'filament_retraction_length',
        'nozzle_temperature',
        'print_host',
        'printhost_apikey',
      ],
    });
  });

  it('lists a key changed in two unquoted groups once', () => {
    const described = describeSlicerSettings(
      settings({
        filament_settings_id: '"Cat PLA Black";"Cat PLA Pink"',
        different_settings_to_system:
          'brim_type;sparse_infill_density;nozzle_temperature;nozzle_temperature;print_host',
      }),
    );
    expect(described.profiles.filaments).toHaveLength(2);
    expect(described.changedFromBase.ungrouped).toEqual([
      'brim_type',
      'sparse_infill_density',
      'nozzle_temperature',
      'print_host',
    ]);
  });

  it('counts the filaments by the profiles the file names, not by a longer base list', () => {
    const described = describeSlicerSettings(
      settings({
        filament_settings_id: '"Cat PLA Black"',
        inherits_group: 'Cat Base;Cat PLA;Cat PETG;Cat Tower',
      }),
    );
    expect(described.profiles.filaments).toEqual([{ name: 'Cat PLA Black', base: 'Cat PLA' }]);
  });

  it('leaves the base empty for a profile that is a base profile itself', () => {
    const described = describeSlicerSettings(
      settings({
        print_settings_id: '0.12mm Fine @Cat Tower',
        filament_settings_id: '"Generic PETG @Cat Tower"',
        printer_settings_id: 'Cat Tower 0.4 nozzle - Copy',
        inherits_group: ';;"Cat Tower 0.4 nozzle"',
        different_settings_to_system: 'seam_position;;print_host',
      }),
    );
    expect(described.profiles.print.base).toBeNull();
    expect(described.profiles.filaments).toEqual([{ name: 'Generic PETG @Cat Tower', base: null }]);
    expect(described.profiles.printer.base).toBe('Cat Tower 0.4 nozzle');
    expect(described.changedFromBase).toEqual({
      print: ['seam_position'],
      filaments: [[]],
      printer: ['print_host'],
      ungrouped: [],
    });
  });

  it('gives empty groups when the slicer names no base profiles, as PrusaSlicer does', () => {
    const described = describeSlicerSettings(
      settings({
        print_settings_id: '0.20mm QUALITY @Cat Tower',
        filament_settings_id: '"Cat PLA Grey";"Cat PLA Pink"',
        printer_settings_id: 'Cat Tower 0.4',
      }),
    );
    expect(described.profiles).toEqual({
      print: { name: '0.20mm QUALITY @Cat Tower', base: null },
      filaments: [
        { name: 'Cat PLA Grey', base: null },
        { name: 'Cat PLA Pink', base: null },
      ],
      printer: { name: 'Cat Tower 0.4', base: null },
    });
    expect(described.changedFromBase).toEqual({
      print: [],
      filaments: [[], []],
      printer: [],
      ungrouped: [],
    });
  });

  it('keeps groups for slots the file lists in its groups only', () => {
    const described = describeSlicerSettings(
      settings({
        inherits_group: 'Cat Base;Cat PLA;Cat PETG;Cat Tower',
        different_settings_to_system: 'a;;b;c',
      }),
    );
    expect(described.profiles.print).toEqual({ name: null, base: 'Cat Base' });
    expect(described.profiles.filaments).toEqual([
      { name: null, base: 'Cat PLA' },
      { name: null, base: 'Cat PETG' },
    ]);
    expect(described.changedFromBase.filaments).toEqual([[], ['b']]);
  });
});
