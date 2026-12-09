import { BED_PROFILE } from './bed-level.ts';

/**
 * The command a controlled measurement sends to probe the bed (bed level spec 5.4). `ADAPTIVE=1`
 * over the one object the farm defines across the whole mesh area probes all of it and saves the
 * mesh into no profile, so Klipper has nothing for `SAVE_CONFIG`. Where Klipper saves it all the
 * same (no `[exclude_object]`, a round bed), `PROFILE` keeps it from storing the result as
 * `default` and replacing the user's own profile.
 */
export const DEFAULT_MEASUREMENT_COMMAND = `BED_MESH_CALIBRATE PROFILE=${BED_PROFILE} ADAPTIVE=1`;

export type MeasurementCommandProblem =
  | 'empty'
  | 'too_many_lines'
  | 'line_too_long'
  | 'not_a_named_command'
  | 'forbidden_command'
  | 'profile_missing';

export type MeasurementCommandResult =
  | { ok: true; lines: string[] }
  /** `line` is the 1-based number of the offending line in the text as typed, blank lines counted. */
  | { ok: false; problem: MeasurementCommandProblem; line: number };

const MAX_LINES = 5;
const MAX_LINE_LENGTH = 200;

/**
 * A Klipper extended command name. Klipper reads a name as its first run of letters and underscores
 * plus the digits right after it, so `CAT_2_TOYS` would run `CAT_2`; digits may only end a name. Two
 * characters at least before any digit, so traditional G-code such as `G28` or `M104` never passes.
 */
const NAME = /^[A-Z][A-Z_]+[0-9]*$/;
const PARAMETER = /^([A-Z][A-Z0-9_]*)=([A-Za-z0-9_.,+-]+)$/;

/**
 * Commands a measurement must never send: they write the configuration, restart or stop the
 * printer, start a print, change the user's mesh profiles or offsets, or take over the heaters and
 * the position, which the farm controls itself during a measurement.
 */
const FORBIDDEN = new Set([
  'SAVE_CONFIG',
  'RESTART',
  'FIRMWARE_RESTART',
  'EMERGENCY_STOP',
  'SDCARD_PRINT_FILE',
  'SDCARD_RESET_FILE',
  'BED_MESH_PROFILE',
  'BED_MESH_CLEAR',
  'BED_MESH_OFFSET',
  'SET_GCODE_OFFSET',
  'SET_HEATER_TEMPERATURE',
  'TURN_OFF_HEATERS',
  'SET_KINEMATIC_POSITION',
  'FORCE_MOVE',
  'PROBE_CALIBRATE',
  'Z_ENDSTOP_CALIBRATE',
  'Z_OFFSET_APPLY_PROBE',
  'Z_OFFSET_APPLY_ENDSTOP',
  'PID_CALIBRATE',
  'SHAPER_CALIBRATE',
  'DELTA_CALIBRATE',
]);

/**
 * Checks the measurement command a person configured (bed level spec 5.4, 7.3) and returns the lines
 * to send, trimmed and with single spaces. Each line is a named command with `KEY=VALUE` parameters
 * and nothing Klipper would read as a comment, a quoted string, a template or a second command.
 */
export function parseMeasurementCommand(text: string): MeasurementCommandResult {
  const lines: Array<{ text: string; number: number }> = [];
  text.split('\n').forEach((raw, index) => {
    const trimmed = raw.trim();
    if (trimmed !== '') lines.push({ text: trimmed, number: index + 1 });
  });
  if (lines.length === 0) return { ok: false, problem: 'empty', line: 1 };
  const extra = lines[MAX_LINES];
  if (extra !== undefined) return { ok: false, problem: 'too_many_lines', line: extra.number };

  const result: string[] = [];
  for (const { text: line, number } of lines) {
    const problem = lineProblem(line);
    if (problem !== null) return { ok: false, problem, line: number };
    result.push(line.split(/\s+/).join(' '));
  }
  return { ok: true, lines: result };
}

function lineProblem(line: string): MeasurementCommandProblem | null {
  if (line.length > MAX_LINE_LENGTH) return 'line_too_long';
  const [name = '', ...rest] = line.split(/\s+/);
  if (!NAME.test(name)) return 'not_a_named_command';
  const parameters = new Map<string, string>();
  for (const word of rest) {
    const match = PARAMETER.exec(word);
    if (match === null) return 'not_a_named_command';
    const [, key = '', value = ''] = match;
    // Klipper keeps the last of two equal keys; a second PROFILE could undo the first.
    if (parameters.has(key)) return key === 'PROFILE' ? 'profile_missing' : 'not_a_named_command';
    parameters.set(key, value);
  }
  if (FORBIDDEN.has(name)) return 'forbidden_command';
  if (name === 'BED_MESH_CALIBRATE' && parameters.get('PROFILE') !== BED_PROFILE) {
    return 'profile_missing';
  }
  return null;
}
