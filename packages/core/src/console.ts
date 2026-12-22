/** The longest line the console sends. */
export const CONSOLE_LINE_MAX = 500;

/** One line of a printer's console: a command some program sent, or what the printer said. */
export interface ConsoleLine {
  /** When, by the printer's own clock, in seconds since 1970; it also tells lines apart. */
  time: number;
  kind: 'command' | 'response';
  text: string;
}

/** A command the printer knows, with the description its firmware gives it. */
export interface ConsoleCommandHelp {
  name: string;
  help: string;
}

/**
 * Why a line of the console is refused: it is `not_a_command`, it would start a print around the
 * farm's checks (`print_from_farm`), or it is `not_during_print`.
 */
export type ConsoleRefusal = 'not_a_command' | 'print_from_farm' | 'not_during_print';

/** What the console's rules read of a printer. */
export interface ConsoleView {
  /** The job's state; null while unknown, which counts as a print. */
  job: string | null;
  /** The `gcode_macro` names the printer lists. */
  macros: readonly string[];
}

/** Questions and messages: they change nothing on the printer (console design, rule 4). */
const QUESTIONS: ReadonlySet<string> = new Set([
  'M105',
  'M114',
  'M115',
  'M117',
  'M118',
  'STATUS',
  'HELP',
  'ECHO',
  'GET_POSITION',
  'QUERY_ADC',
  'QUERY_FILAMENT_SENSOR',
  'BED_MESH_OUTPUT',
  'SET_DISPLAY_TEXT',
]);

/** Settings a print takes: they neither move, heat nor wait. */
const TUNING: ReadonlySet<string> = new Set([
  'M106',
  'M107',
  'SET_FAN_SPEED',
  'M204',
  'M220',
  'M221',
  'SET_PRESSURE_ADVANCE',
  'SET_VELOCITY_LIMIT',
  'SET_LED',
]);

/** The commands that start a print from a file, or choose the file first. */
const PRINT_STARTS: ReadonlySet<string> = new Set(['SDCARD_PRINT_FILE', 'M23', 'M24']);

const IDLE_JOBS: ReadonlySet<string> = new Set(['standby', 'complete', 'cancelled', 'error']);

/** The command that halts Klipper; the farm sends it past the queue, never as a line. */
export const EMERGENCY_COMMAND = 'M112';

/**
 * The command a line runs, read as Klipper reads it (`GCodeDispatch._process_commands`): without
 * the comment and a line number, the name ends where the next letter starts, so `M104S200` is
 * `M104`. Null when there is none.
 */
export function consoleCommand(line: string): string | null {
  const code = (line.split(';')[0] ?? '').trim().toUpperCase();
  const parts = code.split(/([A-Z_]+|[A-Z*])/);
  const numbered = parts.slice(0, 2).join('') === 'N';
  const name = (numbered ? parts.slice(3, 5) : parts.slice(0, 3)).join('').trim();
  // `M117 5 cats` reads as `M117 5`; Klipper then takes the first word.
  const word = name.split(/\s/)[0] ?? '';
  return /^[A-Z_]/.test(word) ? word : null;
}

function isMacro(name: string, macros: readonly string[]): boolean {
  return macros.some((macro) => macro.toUpperCase() === name);
}

/**
 * Whether a command may go while a print runs: one known neither to move nor to heat, which no
 * macro of the printer replaces.
 */
export function worksDuringPrint(name: string, macros: readonly string[]): boolean {
  return (QUESTIONS.has(name) || TUNING.has(name)) && !isMacro(name, macros);
}

/** Whether a line only asks or shows something, so the printer is as before after it. */
export function isConsoleQuestion(line: string, macros: readonly string[]): boolean {
  const name = consoleCommand(line);
  return name !== null && QUESTIONS.has(name) && !isMacro(name, macros);
}

/** Why the printer does not take a line of the console now, or null (console design, rules 3 to 5). */
export function consoleRefusal(line: string, view: ConsoleView): ConsoleRefusal | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a line break would start another command.
  if (line.length > CONSOLE_LINE_MAX || /[\u0000-\u001f\u007f]/.test(line)) return 'not_a_command';
  const name = consoleCommand(line);
  if (name === null) return 'not_a_command';
  if (PRINT_STARTS.has(name)) return 'print_from_farm';
  const idle = view.job !== null && IDLE_JOBS.has(view.job);
  return idle || worksDuringPrint(name, view.macros) ? null : 'not_during_print';
}
