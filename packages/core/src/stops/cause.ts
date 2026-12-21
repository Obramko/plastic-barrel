/** Why a printer stopped, as far as Klipper's message tells (explain printer stops spec, part 1). */
export const STOP_CAUSES = [
  'board_lost',
  'board_unreachable',
  'board_waiting',
  'emergency_stop',
  'heater_slow',
  'sensor_out_of_range',
  'driver_silent',
  'driver_error',
  'host_too_slow',
  'no_trigger',
  'probe_uneven',
  'move_out_of_range',
  'cold_extrude',
] as const;
export type StopCause = (typeof STOP_CAUSES)[number];

/** A stop the farm can explain. */
export interface RecognisedStop {
  cause: StopCause;
  /** What the message names, such as the heater `heater_bed` or the endstop `z`; null when nothing. */
  subject: string | null;
  /** The first line of Klipper's message, without what a printer wrapped around it. */
  line: string;
}

/**
 * Klipper's own wording, each at the start of the message: a macro may quote any of it further on.
 * The first group, when there is one, is the subject.
 */
const PATTERNS: ReadonlyArray<readonly [RegExp, StopCause]> = [
  [/^Lost communication with MCU '([^']*)'/, 'board_lost'],
  [/^mcu '([^']*)': Unable to connect/, 'board_unreachable'],
  [/^Failed automated reset of MCU '([^']*)'/, 'board_unreachable'],
  [/^Can not update MCU '?([^']*?)'? config as it is shutdown/, 'board_waiting'],
  [/^Shutdown due to (?:webhooks request|M112 command)/, 'emergency_stop'],
  [/^Command request/, 'emergency_stop'],
  [/^Heater (\S+) not heating at expected rate/, 'heater_slow'],
  [/^ADC out of range/, 'sensor_out_of_range'],
  [/^Unable to (?:read|write) tmc uart '([^']*)'/, 'driver_silent'],
  [/^TMC '([^']*)' reports error/, 'driver_error'],
  [/^(?:Timer too close|Missed scheduling of next )/, 'host_too_slow'],
  [/^No trigger on (\S+) after full movement/, 'no_trigger'],
  [/^Probe samples exceed samples_tolerance/, 'probe_uneven'],
  [/^Move out of range/, 'move_out_of_range'],
  [/^Extrude below minimum temp/, 'cold_extrude'],
];

/**
 * Some firmware sends `{"code":"key1","msg":"…","values":[…]}`, the values left out now and then, with
 * bare line breaks inside, which is no JSON, or escaped ones.
 */
const WRAPPED =
  /^\s*\{\s*"code"\s*:[^,]*,\s*"msg"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"values"\s*:[\s\S]*)?\}\s*$/;
const LINE_BREAK = /\n|\\n/;
/** A board's own reason stands after this. */
const BOARD = /^(?:Previous )?MCU '[^']*' shutdown: /;

/** The stop a message of Klipper tells of; null for one the farm has no explanation for. */
export function recogniseStop(message: string | null): RecognisedStop | null {
  if (message === null) return null;
  const line = ((WRAPPED.exec(message)?.[1] ?? message).trim().split(LINE_BREAK)[0] ?? '').trim();
  const said = line.replace(BOARD, '');
  for (const [pattern, cause] of PATTERNS) {
    const found = pattern.exec(said);
    if (found !== null) return { cause, subject: found[1] ?? null, line };
  }
  return null;
}

/** Whether several printers stopping with it in one moment points at the power they share. */
export function sharedCause(cause: StopCause): boolean {
  return cause === 'board_lost' || cause === 'board_unreachable' || cause === 'driver_silent';
}
