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

/** Questions and messages: they change nothing on the printer (console design, rule 6). */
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

/** The command that halts Klipper; the farm sends it past the queue, never as a line. */
const EMERGENCY_COMMAND = 'M112';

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

/** The commands of a text, line by line, without its blank lines and comments. */
function commandsOf(text: string): string[] {
  return text.split('\n').flatMap((line) => consoleCommand(line) ?? []);
}

/** Whether a text typed at the console has `M112` on any line: the printer then stops at once. */
export function isEmergencyStop(text: string): boolean {
  return commandsOf(text).includes(EMERGENCY_COMMAND);
}

/** Whether a text only asks or shows something, so the printer is as before after it. */
export function isConsoleQuestion(text: string): boolean {
  return commandsOf(text).every((name) => QUESTIONS.has(name));
}
