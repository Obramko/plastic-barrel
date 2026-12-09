import { describe, expect, it } from 'vitest';
import { DEFAULT_MEASUREMENT_COMMAND, parseMeasurementCommand } from './bed-command.ts';

describe('parseMeasurementCommand', () => {
  it('accepts the default command as one line', () => {
    expect(parseMeasurementCommand(DEFAULT_MEASUREMENT_COMMAND)).toEqual({
      ok: true,
      lines: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1'],
    });
  });

  it('accepts gantry levelling before the mesh', () => {
    expect(
      parseMeasurementCommand('Z_TILT_ADJUST\nBED_MESH_CALIBRATE PROFILE=plastic_barrel'),
    ).toEqual({ ok: true, lines: ['Z_TILT_ADJUST', 'BED_MESH_CALIBRATE PROFILE=plastic_barrel'] });
  });

  it('accepts a macro wrapper', () => {
    expect(parseMeasurementCommand('MEASURE_CAT_BED')).toEqual({
      ok: true,
      lines: ['MEASURE_CAT_BED'],
    });
  });

  it('drops blank lines and stray spaces', () => {
    expect(
      parseMeasurementCommand(
        '\n  Z_TILT_ADJUST\r\n\n\tBED_MESH_CALIBRATE   PROFILE=plastic_barrel  \n',
      ),
    ).toEqual({ ok: true, lines: ['Z_TILT_ADJUST', 'BED_MESH_CALIBRATE PROFILE=plastic_barrel'] });
  });

  it('accepts parameters with numbers, signs, dots and commas', () => {
    expect(
      parseMeasurementCommand(
        'BED_MESH_CALIBRATE PROFILE=plastic_barrel MESH_MIN=10.5,10 PROBE_COUNT=5,5',
      ).ok,
    ).toBe(true);
    expect(
      parseMeasurementCommand('SCRATCHING_POST_LEVEL SPEED=-1.5 OFFSET=+2 MODE=wide_feather').ok,
    ).toBe(true);
  });

  it.each([
    ['', 'empty', 1],
    ['  \n\n ', 'empty', 1],
    [Array.from({ length: 6 }, () => 'Z_TILT_ADJUST').join('\n'), 'too_many_lines', 6],
    [`Z_TILT_ADJUST\n\n${'A'.repeat(201)}`, 'line_too_long', 3],
    ['G28', 'not_a_named_command', 1],
    ['M104 S200', 'not_a_named_command', 1],
    ['Z_TILT_ADJUST\nG1 Z10', 'not_a_named_command', 2],
    ['BED_MESH_CALIBRATE; M112', 'not_a_named_command', 1],
    ['BED_MESH_CALIBRATE PROFILE="plastic_barrel"', 'not_a_named_command', 1],
    ['BED_MESH_CALIBRATE PROFILE={printer.cat}', 'not_a_named_command', 1],
    ['bed_mesh_calibrate profile=default', 'not_a_named_command', 1],
    ['BED_MESH_CALIBRATE profile=default', 'not_a_named_command', 1],
    ['MEASURE_CAT_BED #comment', 'not_a_named_command', 1],
    ['N10 MEASURE_CAT_BED', 'not_a_named_command', 1],
    ['LASER_MOUSE_2_POINTS', 'not_a_named_command', 1],
    ['SAVE_CONFIG', 'forbidden_command', 1],
    ['FIRMWARE_RESTART', 'forbidden_command', 1],
    ['BED_MESH_PROFILE REMOVE=default', 'forbidden_command', 1],
    ['Z_TILT_ADJUST\nTURN_OFF_HEATERS', 'forbidden_command', 2],
    ['SET_KINEMATIC_POSITION Z=0', 'forbidden_command', 1],
    ['PROBE_CALIBRATE', 'forbidden_command', 1],
    ['BED_MESH_CALIBRATE', 'profile_missing', 1],
    ['BED_MESH_CALIBRATE PROFILE=default', 'profile_missing', 1],
    ['BED_MESH_CALIBRATE PROFILE=plastic_barrel PROFILE=default', 'profile_missing', 1],
  ] as const)('refuses %j: %s on line %i', (text, problem, line) => {
    expect(parseMeasurementCommand(text)).toEqual({ ok: false, problem, line });
  });

  it('allows a line of exactly 200 characters', () => {
    expect(parseMeasurementCommand(`CAT_${'A'.repeat(196)}`).ok).toBe(true);
  });

  it('allows five lines', () => {
    expect(
      parseMeasurementCommand(Array.from({ length: 5 }, () => 'Z_TILT_ADJUST').join('\n')).ok,
    ).toBe(true);
  });
});
