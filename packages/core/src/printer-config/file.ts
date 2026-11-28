import type { ResolvedSetting } from '../settings.ts';
import { type PrinterQuirk, quirkConfigText } from './quirks.ts';

/**
 * The Klipper config file the farm writes and keeps on each printer (F213 design, sections 3 and 4).
 * The owner includes it once at the end of `printer.cfg`; the farm decides what is in it.
 */

/** The file's name in the printer's config folder; the only config file the farm writes. */
export const FARM_CONFIG_FILE = 'plastic-barrel.cfg';

/** The line `printer.cfg` needs, at its very end, before Klipper's `SAVE_CONFIG` block. */
export const FARM_CONFIG_INCLUDE = `[include ${FARM_CONFIG_FILE}]`;

/** The macro whose `version` variable tells which file Klipper loaded. */
export const STAMP_MACRO = '_PB_CONFIG';

/** The macro a sensor the farm took over runs on a runout. */
export const RUNOUT_MACRO = '_PB_RUNOUT';

/** The delayed G-code that watches the length after a runout. */
export const RUNOUT_WATCH = '_PB_RUNOUT_WATCH';

/** The prefix of every macro the farm owns; only these take live variables. */
export const FARM_MACRO_PREFIX = '_PB_';

/** A `filament_switch_sensor` as Klipper loaded it. */
export interface SwitchSensorConfig {
  /** The name after `filament_switch_sensor`. */
  name: string;
  pauseOnRunout: boolean;
  /** Its `runout_gcode`, '' for none. */
  runoutGcode: string;
}

/** A macro variable the farm sets live, without a restart (design 3.5). */
export interface LiveVariable {
  macro: string;
  variable: string;
  value: number;
}

export interface FarmConfigFile {
  text: string;
  /** A hash of everything in the file but the live values; Klipper reports it as loaded. */
  version: string;
  live: LiveVariable[];
  /** The switch sensors the file makes run the runout macro. */
  takenOver: string[];
  /** The switch sensors with a length set that the file leaves alone (design 4.3). */
  leftAlone: string[];
}

const HEADER = `# Managed by plastic-barrel. Do not edit: the farm writes this file again and your changes go.
# Include it once, at the very end of printer.cfg, before the SAVE_CONFIG block:
#   ${FARM_CONFIG_INCLUDE}
`;

/** Pauses at once without a length; otherwise notes the filament used so far and starts watching. */
function runoutMacro(extraMm: string): string {
  return `# Runs from a filament sensor's runout_gcode while a print runs.
[gcode_macro ${RUNOUT_MACRO}]
description: plastic-barrel: print on after a runout, then pause
variable_extra_mm: ${extraMm}
variable_start_mm: -1
gcode:
  {% if extra_mm <= 0 %}
    PAUSE
  {% else %}
    {% set used = printer.print_stats.filament_used * printer.gcode_move.extrude_factor %}
    SET_GCODE_VARIABLE MACRO=${RUNOUT_MACRO} VARIABLE=start_mm VALUE={used}
    UPDATE_DELAYED_GCODE ID=${RUNOUT_WATCH} DURATION=1
  {% endif %}

# Once a second: pauses once the print used extra_mm since the runout, waits while it is paused,
# and stops when it ended or was cancelled.
[delayed_gcode ${RUNOUT_WATCH}]
gcode:
  {% set runout = printer["gcode_macro ${RUNOUT_MACRO}"] %}
  {% set state = printer.print_stats.state %}
  {% set used = printer.print_stats.filament_used * printer.gcode_move.extrude_factor %}
  {% if runout.start_mm < 0 %}
  {% elif state == "paused" %}
    UPDATE_DELAYED_GCODE ID=${RUNOUT_WATCH} DURATION=1
  {% elif state != "printing" %}
    SET_GCODE_VARIABLE MACRO=${RUNOUT_MACRO} VARIABLE=start_mm VALUE=-1
  {% elif used - runout.start_mm >= runout.extra_mm %}
    SET_GCODE_VARIABLE MACRO=${RUNOUT_MACRO} VARIABLE=start_mm VALUE=-1
    PAUSE
  {% else %}
    UPDATE_DELAYED_GCODE ID=${RUNOUT_WATCH} DURATION=1
  {% endif %}
`;
}

function sensorOverride(name: string): string {
  return `[filament_switch_sensor ${name}]
pause_on_runout: False
runout_gcode: ${RUNOUT_MACRO}
`;
}

/** Whether a sensor runs the farm's macro already, or pauses at once with no G-code of its own. */
function mayTakeOver(sensor: SwitchSensorConfig): boolean {
  const gcode = sensor.runoutGcode.trim();
  return gcode === RUNOUT_MACRO || (sensor.pauseOnRunout && gcode === '');
}

/** A short stable hash (cyrb53, 52 bits as 12 hex digits); core also runs in the browser. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, '0').slice(-12);
}

/** Own Klipper text and the level of the setting it comes from (design 7.3). */
export interface OwnKlipperText {
  text: string;
  from: ResolvedSetting<unknown>['from'];
}

/**
 * The file for one printer from its switch sensors, its runout length, the quirks that apply and its
 * own Klipper text (design 3, 4 and 7.5). The text is the same for the same facts; the version
 * changes only when a section does, not with the length.
 */
export function farmConfigFile(input: {
  switchSensors: readonly SwitchSensorConfig[];
  runoutExtraMm: number;
  /** The quirks whose sections apply, in the registry's order. */
  quirks?: readonly PrinterQuirk[];
  ownText?: OwnKlipperText | null;
}): FarmConfigFile {
  const extraMm = Math.max(0, Math.round(input.runoutExtraMm));
  const sensors = [...input.switchSensors].sort((a, b) => a.name.localeCompare(b.name));
  const takenOver: string[] = [];
  const leftAlone: string[] = [];
  if (extraMm > 0) {
    for (const sensor of input.switchSensors) {
      (mayTakeOver(sensor) ? takenOver : leftAlone).push(sensor.name);
    }
  }
  const overrides = sensors
    .filter((sensor) => takenOver.includes(sensor.name))
    .map((sensor) => sensorOverride(sensor.name));
  const quirks = (input.quirks ?? []).map(
    (quirk) => `# Quirk: ${quirk.id}\n${quirkConfigText(quirk)}`,
  );
  const own = input.ownText?.text.trim() ?? '';
  const ownPart =
    own === '' ? [] : [`# Own Klipper config from the ${input.ownText?.from}\n${own}\n`];
  const body = (length: string) =>
    [runoutMacro(length), ...overrides, ...quirks, ...ownPart].join('\n');
  const version = hash(body('LIVE'));
  const stamp = `[gcode_macro ${STAMP_MACRO}]
description: plastic-barrel: the version of this file Klipper loaded
variable_version: "${version}"
gcode:
`;
  return {
    text: [HEADER, stamp, body(String(extraMm))].join('\n'),
    version,
    live: [{ macro: RUNOUT_MACRO, variable: 'extra_mm', value: extraMm }],
    takenOver,
    leftAlone,
  };
}
