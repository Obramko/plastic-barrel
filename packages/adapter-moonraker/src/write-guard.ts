import {
  BED_PROFILE,
  type CheckedDeletePath,
  type CheckedUploadPath,
  FARM_CONFIG_FILE,
  FARM_MACRO_PREFIX,
  FEED_FEED_MM_MIN,
  FEED_MM,
  feedKeyOf,
  isBabystep,
  isMoveStep,
  type JobState,
  type KlippyState,
  MAX_MOVE_FEED_MM_MIN,
  MOVE_STEPS_MM,
  type MoveAxis,
  mayDelete,
  parseMeasurementCommand,
} from '@plastic-barrel/core';
import { READ_ONLY_METHODS } from './adapter.ts';
import { type ForceMotion, forceMoveSteps } from './force-move.ts';

/**
 * The only G-code the manager sends of its own, as typed steps (H19). `printer.gcode.script` takes
 * nothing else but what a person typed at the console (ADR 0025), so a typo or an injected line can
 * never reach a printer as `SAVE_CONFIG` or `M112`.
 */
export type GcodeStep =
  /** Heats one heater the printer listed to a target within its `max_temp`, without waiting. */
  | { kind: 'set_heater'; heater: string; targetC: number }
  /** Switches every heater off. */
  | { kind: 'heaters_off' }
  /** Switches the stepper motors off. */
  | { kind: 'motors_off' }
  /** Homes every axis; Klipper answers once the printer is homed. */
  | { kind: 'home' }
  /**
   * Sets a Klipper `output_pin` or `pwm_tool` the printer listed, from 0 (off) to 1 (full); a pin
   * without PWM takes only 0 or 1.
   */
  | { kind: 'set_pin'; pin: string; value: number }
  /**
   * Sets a Klipper LED the printer listed, each colour from 0 to 1. `SYNC=0` keeps it from waiting
   * for the print's moves and from resetting the printer's idle timeout.
   */
  | { kind: 'set_led'; led: string; red: number; green: number; blue: number }
  /**
   * Sets the white channel of a Klipper LED the printer listed, from 0 to 1, with `SYNC=0` as for
   * `set_led`. `SET_LED` sets every channel it is not given to 0, so the colours go off with it.
   */
  | { kind: 'set_led_white'; led: string; white: number }
  /** Runs a `gcode_macro` the printer listed, by its bare name and with no parameters. */
  | { kind: 'run_macro'; macro: string }
  /**
   * Sets a number on a variable of a macro of the farm's own config file (`_PB_`, F213 design 3.5),
   * which the printer listed; of other macros only a tool's spool is ever set.
   */
  | { kind: 'set_farm_variable'; macro: string; variable: string; value: number }
  /**
   * Sets the spool a tool's `T<n>` macro keeps, or null for none, the way Fluidd and Mainsail do
   * (untracked filament per head design 8.4).
   */
  | { kind: 'set_tool_spool'; tool: number; spoolId: number | null }
  /** Saves the spool of a tool among the printer's `[save_variables]`, or null for none. */
  | { kind: 'save_tool_spool'; tool: number; spoolId: number | null }
  /**
   * Moves the toolhead along one axis by a distance of the step list, relative to where it is, and
   * leaves the printer's G-code state (absolute or relative, the feed rate) as it found it.
   */
  | { kind: 'move'; axis: MoveAxis; distanceMm: number; feedMmMin: number }
  /**
   * Turns one motor by a distance, homed or not, with no limit checked and Klipper's position left as
   * it was; one of the turns `forceMoveSteps` plans, and nothing else.
   */
  | {
      kind: 'force_move';
      stepper: string;
      distanceMm: number;
      velocityMmS: number;
      accelMmS2: number;
    }
  /** Waits for the end of the move or the forced move before it, so the script answers after it. */
  | { kind: 'wait_moves' }
  /** Feeds `FEED_MM` of filament through the active nozzle and leaves the G-code state as it was. */
  | { kind: 'feed_filament' }
  /** Shifts the Z offset by one babystep and moves the nozzle with it. */
  | { kind: 'babystep'; adjustMm: number }
  /**
   * Skips an object of the print by its name (Klipper's `EXCLUDE_OBJECT`). The name goes in double
   * quotes: Klipper splits extended parameters as a shell does, so a name with spaces stays whole.
   */
  | { kind: 'exclude_object'; name: string }
  /**
   * Ends the repeats of a file that prints its plate again and again after the pass under way
   * (Klipper's `[sdcard_loop]`); only while a job prints or is paused.
   */
  | { kind: 'end_repeats' }
  /** Writes the Z offset into the probe's or the endstop's position, for a later `save_config`. */
  | { kind: 'apply_z_offset'; source: 'probe' | 'endstop' }
  /** Saves what Klipper holds for the configuration and restarts it; only while the job is idle. */
  | { kind: 'save_config' }
  /** Levels the gantry by the printer's own command. */
  | { kind: 'level'; command: 'Z_TILT_ADJUST' | 'QUAD_GANTRY_LEVEL' }
  /** Probes a new bed mesh. */
  | { kind: 'bed_mesh' }
  /**
   * Moves the toolhead to a point over the bed in absolute coordinates, Z first, and leaves the
   * printer's G-code state as it found it (bed level 5.3 step 3).
   */
  | { kind: 'park'; x: number; y: number; z: number }
  /** The bed measurement command of the setting, one line each (bed level 5.4). */
  | { kind: 'bed_measure'; lines: readonly string[] }
  /** Removes the farm's own mesh profile, so no `SAVE_CONFIG` can write it (bed level 5.4). */
  | { kind: 'mesh_remove' }
  /** Loads a mesh profile the printer listed, the one that was active before a measurement. */
  | { kind: 'mesh_load'; profile: string }
  /** Clears the active mesh, when none was active before a measurement. */
  | { kind: 'mesh_clear' }
  /**
   * Defines one object over the area the printer's `bed_mesh` probes (`mesh_min`, `mesh_max`), so
   * `BED_MESH_CALIBRATE ADAPTIVE=1` probes all of it and saves the mesh into no profile, leaving
   * nothing for `SAVE_CONFIG` (bed level 5.4).
   */
  | { kind: 'mesh_area'; min: readonly [number, number]; max: readonly [number, number] }
  /** Forgets every object defined and skipped, as a new print file does; only while nothing prints. */
  | { kind: 'objects_reset' }
  /**
   * Probes the bed over each levelling screw and works out how far to turn it, the first screw the
   * base; no `DIRECTION` and no `MAX_DEVIATION`.
   */
  | { kind: 'screws_tilt' }
  /**
   * Sets a fan's speed in whole per cent: the part cooling fan (`fan`) by `M106`, a `fan_generic`
   * the printer listed by `SET_FAN_SPEED`. Fans Klipper runs by itself are never set.
   */
  | { kind: 'set_fan'; fan: string; speedPct: number }
  /**
   * Runs a macro bound to a maintenance action, with at most its temperature and its tool, both
   * numbers, under the parameter names of the binding.
   */
  | {
      kind: 'bound_macro';
      macro: string;
      temp?: { param: string; valueC: number };
      tool?: { param: string; index: number };
    };

/** A number of a light step as Klipper reads it: plain decimals, never an exponent. */
function lightNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

/** The line of one step. A heater name is a Klipper object name, such as `heater_bed`. */
export function stepLine(step: GcodeStep): string {
  switch (step.kind) {
    case 'set_heater':
      return `SET_HEATER_TEMPERATURE HEATER=${step.heater} TARGET=${step.targetC}`;
    case 'heaters_off':
      return 'TURN_OFF_HEATERS';
    case 'motors_off':
      return 'M84';
    case 'home':
      return 'G28';
    case 'set_pin':
      return `SET_PIN PIN=${step.pin} VALUE=${lightNumber(step.value)}`;
    case 'set_led':
      return `SET_LED LED=${step.led} RED=${lightNumber(step.red)} GREEN=${lightNumber(step.green)} BLUE=${lightNumber(step.blue)} SYNC=0`;
    case 'set_led_white':
      return `SET_LED LED=${step.led} WHITE=${lightNumber(step.white)} SYNC=0`;
    case 'run_macro':
      return step.macro;
    case 'set_farm_variable':
      return `SET_GCODE_VARIABLE MACRO=${step.macro} VARIABLE=${step.variable} VALUE=${lightNumber(step.value)}`;
    case 'set_tool_spool':
      return `SET_GCODE_VARIABLE MACRO=T${step.tool} VARIABLE=spool_id VALUE=${step.spoolId ?? 'None'}`;
    case 'save_tool_spool':
      return `SAVE_VARIABLE VARIABLE=t${step.tool}__spool_id VALUE=${step.spoolId ?? 'None'}`;
    case 'move':
      return [
        `SAVE_GCODE_STATE NAME=${MOVE_STATE}`,
        'G91',
        `G1 ${step.axis}${lightNumber(step.distanceMm)} F${step.feedMmMin}`,
        `RESTORE_GCODE_STATE NAME=${MOVE_STATE}`,
      ].join('\n');
    case 'feed_filament':
      return FEED_BLOCK;
    case 'force_move':
      return `FORCE_MOVE STEPPER=${step.stepper} DISTANCE=${lightNumber(step.distanceMm)} VELOCITY=${step.velocityMmS} ACCEL=${step.accelMmS2}`;
    case 'wait_moves':
      return WAIT_LINE;
    case 'babystep':
      return `SET_GCODE_OFFSET Z_ADJUST=${lightNumber(step.adjustMm)} MOVE=1`;
    case 'exclude_object':
      return `EXCLUDE_OBJECT NAME="${step.name}"`;
    case 'end_repeats':
      return END_REPEATS_LINE;
    case 'apply_z_offset':
      return step.source === 'probe' ? 'Z_OFFSET_APPLY_PROBE' : 'Z_OFFSET_APPLY_ENDSTOP';
    case 'save_config':
      return 'SAVE_CONFIG';
    case 'level':
      return step.command;
    case 'bed_mesh':
      return 'BED_MESH_CALIBRATE';
    case 'park':
      return [
        `SAVE_GCODE_STATE NAME=${PARK_STATE}`,
        'G90',
        `G1 Z${lightNumber(step.z)} F${PARK_Z_FEED}`,
        `G1 X${lightNumber(step.x)} Y${lightNumber(step.y)} F${PARK_XY_FEED}`,
        `RESTORE_GCODE_STATE NAME=${PARK_STATE}`,
      ].join('\n');
    case 'bed_measure':
      return step.lines.join('\n');
    case 'mesh_remove':
      return `BED_MESH_PROFILE REMOVE=${BED_PROFILE}`;
    case 'mesh_load':
      return `BED_MESH_PROFILE LOAD=${step.profile}`;
    case 'mesh_clear':
      return 'BED_MESH_CLEAR';
    case 'mesh_area': {
      const [x0, y0] = step.min.map(lightNumber);
      const [x1, y1] = step.max.map(lightNumber);
      return `EXCLUDE_OBJECT_DEFINE NAME=${MESH_AREA_OBJECT} POLYGON=[[${x0},${y0}],[${x1},${y0}],[${x1},${y1}],[${x0},${y1}]]`;
    }
    case 'objects_reset':
      return OBJECTS_RESET_LINE;
    case 'screws_tilt':
      return 'SCREWS_TILT_CALCULATE';
    case 'set_fan':
      return step.fan === 'fan'
        ? `M106 S${Math.round((step.speedPct * 255) / 100)}`
        : `SET_FAN_SPEED FAN=${step.fan.slice('fan_generic '.length)} SPEED=${lightNumber(step.speedPct / 100)}`;
    case 'bound_macro': {
      const params = [
        ...(step.temp === undefined ? [] : [`${step.temp.param}=${lightNumber(step.temp.valueC)}`]),
        ...(step.tool === undefined ? [] : [`${step.tool.param}=${step.tool.index}`]),
      ];
      return [step.macro, ...params].join(' ');
    }
  }
}

/** The name a move saves the G-code state under, so the move leaves it as it was. */
const MOVE_STATE = 'pb_move';
/** The one move that only extrudes: relative extrusion, `FEED_MM` at 5 mm/s. */
const FEED_BLOCK = [
  'SAVE_GCODE_STATE NAME=pb_feed',
  'M83',
  `G1 E${FEED_MM} F${FEED_FEED_MM_MIN}`,
  'RESTORE_GCODE_STATE NAME=pb_feed',
].join('\n');
/** The same for a park over the bed. */
const PARK_STATE = 'pb_park';
const PARK_Z_FEED = 600;
const PARK_XY_FEED = 6000;
/** The highest a park lifts the head over the bed, in mm: the soak height's upper limit. */
const PARK_MAX_Z_MM = 100;

/** A command the write guard refused; the message says why. */
export class WriteRefusedError extends Error {}

/**
 * What a printer offers as a light, by the names it lists: pins (`output_pin`, `pwm_tool`) and
 * whether each takes PWM, LEDs (`led`, `neopixel`, `dotstar` and the like), `gcode_macro` names,
 * Moonraker power devices and Moonraker WLED strips.
 */
export interface PrinterLightNames {
  pins: Record<string, { pwm: boolean }>;
  leds: string[];
  macros: string[];
  devices: string[];
  strips: string[];
}

/** What the guard checks commands against: the printer's heaters and, for lights, their names. */
export interface GuardedPrinter {
  /** The heaters the printer listed, with their `max_temp`. */
  heaters: Array<{ id: string; maxTempC: number }>;
  /** Without them every light command is refused. */
  lights?: PrinterLightNames;
  /** The paths the manager recorded on the printer; without them every print start is refused. */
  recordedPaths?: ReadonlySet<string>;
  /** Klipper's state as last seen; without it every restart is refused. */
  klippy?: KlippyState | null;
  /**
   * A person said the firmware restart may end what a Klipper that runs is doing (F188); without it
   * a restart goes only to a Klipper in `shutdown` or `error`.
   */
  interrupt?: boolean;
  /**
   * A person asked for the restart once the printer is free (F208): it then also goes to a `ready`
   * Klipper whose job is known and neither prints nor is paused.
   */
  free?: boolean;
  /** The `gcode_macro` names the printer lists; without them only light macros are known. */
  macros?: readonly string[];
  /** How many tools (extruders) the printer has; without it a tool parameter is refused. */
  tools?: number;
  /** The fans a person may set: whether the printer has a part cooling fan, and its `fan_generic`s. */
  fans?: { part: boolean; generic: readonly string[] };
  /** The job's state as last seen; without it `SAVE_CONFIG` is refused. */
  job?: JobState | null;
  /**
   * The binding of the macro sent with parameters: which parameter takes the temperature and which
   * the tool. Without it a macro takes no parameters.
   */
  binding?: { macro: string; tempParam: string | null; toolParam: string | null };
  /** The motors `FORCE_MOVE` turns; without it, or while a print may run, no such line passes. */
  forceMotion?: ForceMotion | null;
  /** The bed's axis limits in mm; without them a park is refused. */
  axisLimits?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** The mesh profiles the printer holds; without them no profile is loaded. */
  meshProfiles?: readonly string[];
  /** The rectangle the printer's `bed_mesh` probes; without it no mesh area is defined. */
  meshArea?: { min: readonly [number, number]; max: readonly [number, number] } | null;
  /**
   * The bed measurement command being sent, one line each. Its lines pass only while the whole
   * command passes `parseMeasurementCommand`, which allows named commands without raw G-code and
   * insists on the farm's own profile.
   */
  measureCommand?: readonly string[];
  /**
   * The uids of the webcam entries the farm wrote, as last read (ADR 0023); without them no webcam
   * entry is changed or removed.
   */
  farmWebcamUids?: ReadonlySet<string>;
}

/**
 * The one check every command the manager sends passes first (H19). It checks parameters, not
 * only method names, and throws `WriteRefusedError` for anything it does not know to be safe.
 */
export interface WriteGuard {
  /**
   * Every line must be the line of a typed step: a heater, a pin, an LED or a macro the printer
   * listed, within its limits, or one of the fixed lines (heaters off, motors off, homing, applying
   * the Z offset, levelling, the bed mesh, the bed screws, removing the farm's mesh profile,
   * clearing the mesh). A park over the bed, loading a listed mesh profile and the bed measurement
   * command of `printer.measureCommand` pass as `checkBedLine` and `checkMeasureLine` say. A move is one block that saves and
   * restores the G-code state around a relative `G1` of a listed step; a babystep is a listed step.
   * Feeding filament is one fixed block, and passes only while `printer.job` is known and not printing.
   * `FORCE_MOVE` passes only while `printer.job` is known and not printing, and as the whole of a move `forceMoveSteps`
   * plans for one axis of `printer.forceMotion`: every motor, turn and speed of it, and no other line.
   * `SAVE_CONFIG` passes only as a line of its own while `printer.job` is idle. A macro takes
   * parameters only as `printer.binding` names them: a temperature within its tool's `max_temp` and
   * a tool the printer has. A line in the form of a built-in step is checked as that step even
   * when the printer lists a macro of the same name, as firmware that overrides a built-in does.
   */
  gcode(lines: string[], printer: GuardedPrinter): void;
  /**
   * A read-only method with any parameters; `server.spoolman.post_spool_id` with a numeric
   * `spool_id` and nothing else, or with no parameters at all to clear the active spool; `server.spoolman.proxy` with `request_method` GET, a path under `/v1/spool`, an
   * optional plain query and `use_v2_response`, and no body;
   * `machine.device_power.post_device` with a `device` the printer listed and `action` `on` or `off`;
   * `machine.wled.post_strip` with a `strip` the printer listed, `action` `on` or `off` and an
   * optional whole `brightness` from 1 to 255. The last two need `printer`; never `toggle`, whose
   * result is not known in advance. `printer.print.start` with a `filename` in
   * `printer.recordedPaths` and nothing else. `printer.print.resume`, `printer.print.pause` and
   * `printer.print.cancel` with no parameters.
   * `printer.emergency_stop` with no parameters: Klipper
   * halts at once, where a queued `M112` would wait behind the G-code before it, which is why `gcode`
   * refuses that line. `printer.restart` and `printer.firmware_restart` with no parameters, only
   * while `printer.klippy` is `shutdown` or `error`: on a Klipper that runs they end the print. A
   * firmware restart also goes to a Klipper that is `ready` or in `startup` when `printer.interrupt`
   * says a person allowed it, and either restart to a `ready` Klipper with no print running or paused
   * when `printer.free` says a person asked for it once the printer is free.
   * `printer.gcode.script` is refused here: its lines go through `gcode`.
   */
  rpc(method: string, params: unknown, printer?: GuardedPrinter): void;
  /**
   * Uploads go to the `gcodes` root, to the path `placeFile` has just checked and nowhere else, with
   * no `..`, `.` or empty segment and no backslash.
   */
  upload(path: string, root: string, checked: CheckedUploadPath): void;
  /** An upload to the `config` root: only the farm's own `plastic-barrel.cfg`, at the top (F213). */
  configUpload(name: string): void;
  /**
   * A move inside `gcodes`, from a path the manager recorded to a path `placeFile` has just checked.
   * `server.files.move` goes through here and never through `rpc`.
   */
  move(from: string, to: CheckedUploadPath, recordedPaths: ReadonlySet<string>): void;
  /**
   * A delete inside `gcodes` of a path the manager recorded. `server.files.delete_file` goes through
   * here and never through `rpc`.
   */
  remove(path: string, recordedPaths: ReadonlySet<string>): void;
  /**
   * A delete that keeps space free (M2b spec 3.4): the path `pickDeletions` has just chosen, a print
   * file inside `gcodes` outside hidden folders, whether the manager recorded it or not.
   */
  cleanUp(path: string, checked: CheckedDeletePath): void;
}

const HEATER_LINE = /^SET_HEATER_TEMPERATURE HEATER=([A-Za-z0-9_]+) TARGET=(\d+(?:\.\d+)?)$/;
const FIXED_LINES: ReadonlySet<string> = new Set([
  'TURN_OFF_HEATERS',
  'M84',
  'G28',
  'Z_OFFSET_APPLY_PROBE',
  'Z_OFFSET_APPLY_ENDSTOP',
  'Z_TILT_ADJUST',
  'QUAD_GANTRY_LEVEL',
  'BED_MESH_CALIBRATE',
  'SCREWS_TILT_CALCULATE',
  `BED_MESH_PROFILE REMOVE=${BED_PROFILE}`,
  'BED_MESH_CLEAR',
]);
/** Klipper takes this line once every move sent before it has ended. */
const WAIT_LINE = 'M400';
/** The job states in which nothing prints, so a Klipper restart loses nothing. */
const IDLE_JOBS: ReadonlySet<JobState> = new Set(['standby', 'complete', 'cancelled', 'error']);
const NUMBER = '(\\d+(?:\\.\\d+)?)';
const NAME = '([A-Za-z0-9_]+)';
const PIN_LINE = new RegExp(`^SET_PIN PIN=${NAME} VALUE=${NUMBER}$`);
const LED_LINE = new RegExp(
  `^SET_LED LED=${NAME} RED=${NUMBER} GREEN=${NUMBER} BLUE=${NUMBER} SYNC=0$`,
);
const LED_WHITE_LINE = new RegExp(`^SET_LED LED=${NAME} WHITE=${NUMBER} SYNC=0$`);
const MACRO_LINE = new RegExp(`^${NAME}$`);
const FARM_VARIABLE_LINE = new RegExp(
  `^SET_GCODE_VARIABLE MACRO=(${FARM_MACRO_PREFIX}[A-Za-z0-9_]+) VARIABLE=([a-z0-9_]+) VALUE=-?\\d+(?:\\.\\d+)?$`,
);
const TOOL_SPOOL_LINE =
  /^(?:SET_GCODE_VARIABLE MACRO=T(\d+) VARIABLE=spool_id|SAVE_VARIABLE VARIABLE=t(\d+)__spool_id) VALUE=(?:[1-9]\d*|None)$/;
const SIGNED = '(-?\\d+(?:\\.\\d+)?)';
const MOVE_BLOCK = new RegExp(
  `^SAVE_GCODE_STATE NAME=${MOVE_STATE}\\nG91\\nG1 ([XYZ])${SIGNED} F(\\d+)\\nRESTORE_GCODE_STATE NAME=${MOVE_STATE}$`,
);
const PARK_BLOCK = new RegExp(
  `^SAVE_GCODE_STATE NAME=${PARK_STATE}\\nG90\\nG1 Z${NUMBER} F${PARK_Z_FEED}\\nG1 X${SIGNED} Y${SIGNED} F${PARK_XY_FEED}\\nRESTORE_GCODE_STATE NAME=${PARK_STATE}$`,
);
const MESH_LOAD_LINE = new RegExp(`^BED_MESH_PROFILE LOAD=${NAME}$`);
/** The object a measurement defines over the mesh area; a print file defines its own after it. */
const MESH_AREA_OBJECT = 'PLASTIC_BARREL_BED';
const OBJECTS_RESET_LINE = 'EXCLUDE_OBJECT_DEFINE RESET=1';
const END_REPEATS_LINE = 'SDCARD_LOOP_DESIST';
const BABYSTEP_LINE = new RegExp(`^SET_GCODE_OFFSET Z_ADJUST=${SIGNED} MOVE=1$`);
const PART_FAN_LINE = /^M106 S(\d{1,3})$/;
/** One object by a quoted name with nothing that could end the quotes, the line or start a comment. */
const EXCLUDE_LINE = /^EXCLUDE_OBJECT NAME="[^"'\\;\n\r]+"$/;
const GENERIC_FAN_LINE = new RegExp(`^SET_FAN_SPEED FAN=${NAME} SPEED=${NUMBER}$`);
const PARAM = /^([A-Za-z0-9_]+)=(.*)$/;
const SWITCH_ACTIONS: ReadonlySet<unknown> = new Set(['on', 'off']);
const FORBIDDEN = /\b(SAVE_CONFIG|M112|RESTART|FIRMWARE_RESTART)\b/i;

function refuse(message: string): never {
  throw new WriteRefusedError(message);
}

/** Whether a light value read from a line is a number from 0 to 1. */
function unit(text: string): boolean {
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function listed(names: readonly string[], name: string): boolean {
  const lower = name.toLowerCase();
  return names.some((candidate) => candidate.toLowerCase() === lower);
}

/**
 * Checks a line of a pin or LED step; true when it is one and passes, false when the line is not of
 * these steps at all. Refuses a line of these steps that breaks their limits.
 */
function checkLightLine(line: string, printer: GuardedPrinter): boolean {
  const lights = printer.lights;
  const pin = PIN_LINE.exec(line);
  if (pin !== null) {
    const [, name = '', value = ''] = pin;
    const known =
      lights === undefined
        ? undefined
        : Object.entries(lights.pins).find(
            ([candidate]) => candidate.toLowerCase() === name.toLowerCase(),
          )?.[1];
    if (known === undefined) refuse(`The printer has no pin ${name}`);
    if (!unit(value)) refuse(`${value} is outside 0 to 1 for ${name}`);
    if (!known.pwm && value !== '0' && value !== '1') {
      refuse(`${name} has no PWM and takes only 0 or 1`);
    }
    return true;
  }
  const led = LED_LINE.exec(line) ?? LED_WHITE_LINE.exec(line);
  if (led !== null) {
    const [, name = '', ...colours] = led;
    if (lights === undefined || !listed(lights.leds, name))
      refuse(`The printer has no LED ${name}`);
    if (!colours.every(unit)) refuse(`A colour of ${name} is outside 0 to 1`);
    return true;
  }
  return false;
}

/**
 * Checks a heater line; true when the line is one and passes, false when it is not a heater line.
 * Refuses a heater the printer did not list and a target outside 0 to its `max_temp`.
 */
function checkHeaterLine(line: string, printer: GuardedPrinter): boolean {
  const match = HEATER_LINE.exec(line);
  if (match === null) return false;
  const [, id, target] = match;
  const heater = printer.heaters.find((candidate) => candidate.id === id);
  if (heater === undefined) refuse(`The printer has no heater ${id}`);
  const targetC = Number(target);
  if (!(targetC >= 0 && targetC <= heater.maxTempC)) {
    refuse(`${targetC} °C is outside 0 to ${heater.maxTempC} °C for ${id}`);
  }
  return true;
}

function macroListed(printer: GuardedPrinter, name: string): boolean {
  return listed(printer.macros ?? printer.lights?.macros ?? [], name);
}

/** The `max_temp` of a tool's extruder: `extruder` for tool 0, `extruder<n>` for the others. */
function toolMaxTemp(printer: GuardedPrinter, tool: number): number | undefined {
  const id = tool === 0 ? 'extruder' : `extruder${tool}`;
  return printer.heaters.find((heater) => heater.id === id)?.maxTempC;
}

/**
 * Checks a line of the printer control steps; true when it is one and passes, false when the line
 * is not of these steps at all. Refuses a line of these steps that breaks their limits.
 */
function checkControlLine(line: string, printer: GuardedPrinter): boolean {
  const move = MOVE_BLOCK.exec(line);
  if (move !== null) {
    const [, axis = '', distance = '', feed = ''] = move;
    const moveAxis = axis as MoveAxis;
    if (!isMoveStep(moveAxis, Number(distance)))
      refuse(`${distance} mm is not a move step on ${axis}`);
    const feedMmMin = Number(feed);
    if (!(feedMmMin >= 1 && feedMmMin <= MAX_MOVE_FEED_MM_MIN[moveAxis])) {
      refuse(`A feed rate of ${feed} mm/min is outside the limit on ${axis}`);
    }
    return true;
  }
  if (line === FEED_BLOCK) {
    if (printer.job == null || printer.job === 'printing') {
      refuse('Filament is not fed while a print runs');
    }
    return true;
  }
  const part = PART_FAN_LINE.exec(line);
  if (part !== null) {
    if (printer.fans?.part !== true) refuse('The printer has no part cooling fan');
    if (Number(part[1]) > 255) refuse(`${part[1]} is outside 0 to 255 for the part cooling fan`);
    return true;
  }
  const generic = GENERIC_FAN_LINE.exec(line);
  if (generic !== null) {
    const [, name = '', speed = ''] = generic;
    if (!listed(printer.fans?.generic ?? [], name)) refuse(`The printer has no fan ${name}`);
    if (!unit(speed)) refuse(`${speed} is outside 0 to 1 for ${name}`);
    return true;
  }
  if (line.startsWith('EXCLUDE_OBJECT')) {
    if (!EXCLUDE_LINE.test(line)) refuse(`Not the exclusion of one object: ${line}`);
    return true;
  }
  if (line === END_REPEATS_LINE) {
    if (printer.job !== 'printing' && printer.job !== 'paused') {
      refuse('Repeats end only while a file prints');
    }
    return true;
  }
  const babystep = BABYSTEP_LINE.exec(line);
  if (babystep !== null) {
    if (!isBabystep(Number(babystep[1]))) refuse(`${babystep[1]} mm is not a babystep`);
    return true;
  }
  return false;
}

/**
 * Checks the lines of a forced move, all at once: half of one would leave a bed tilted. False when
 * none of them is a `FORCE_MOVE`.
 */
function checkForceMove(lines: readonly string[], printer: GuardedPrinter): boolean {
  if (!lines.some((line) => /^FORCE_MOVE\b/i.test(line))) return false;
  if (printer.job == null || printer.job === 'printing') {
    refuse('FORCE_MOVE is not sent while a print runs');
  }
  const motion = printer.forceMotion;
  const sent = lines.join('\n');
  const planned =
    motion != null &&
    (['X', 'Y', 'Z'] as const).some((axis) =>
      MOVE_STEPS_MM[axis]
        .flatMap((stepMm) => [stepMm, -stepMm])
        .some(
          (distanceMm) =>
            forceMoveSteps(motion, axis, distanceMm).map(stepLine).join('\n') === sent,
        ),
    );
  if (!planned) refuse(`Not a move of one axis the printer offers: ${sent}`);
  return true;
}

/** Checks what a wait for the end of the moves follows: one whole move or forced move, nothing else. */
function checkMoveBeforeWait(lines: readonly string[], printer: GuardedPrinter): void {
  if (checkForceMove(lines, printer)) return;
  const [move = '', ...rest] = lines;
  if (rest.length > 0 || !MOVE_BLOCK.test(move)) refuse(`${WAIT_LINE} only ends a move`);
  checkControlLine(move, printer);
}

/**
 * Checks a line of the bed measurement steps (bed level 5.3, 5.4); true when it is one and passes,
 * false when the line is none of them. Refuses a park outside the bed or above the soak height and
 * a profile the printer does not hold.
 */
function checkBedLine(line: string, printer: GuardedPrinter): boolean {
  const park = PARK_BLOCK.exec(line);
  if (park !== null) {
    const [z, x, y] = park.slice(1).map(Number) as [number, number, number];
    const limits = printer.axisLimits;
    if (limits == null) refuse('The printer has not said where its bed is');
    if (!(x >= limits.minX && x <= limits.maxX && y >= limits.minY && y <= limits.maxY)) {
      refuse(`X${x} Y${y} is outside the bed`);
    }
    if (!(z > 0 && z <= PARK_MAX_Z_MM)) refuse(`Z${z} is outside 0 to ${PARK_MAX_Z_MM} mm`);
    return true;
  }
  if (line === OBJECTS_RESET_LINE) {
    if (printer.job == null || !IDLE_JOBS.has(printer.job)) {
      refuse('The objects of a print are forgotten only while nothing prints');
    }
    return true;
  }
  if (line.startsWith('EXCLUDE_OBJECT_DEFINE ')) {
    const area = printer.meshArea;
    if (area == null || line !== stepLine({ kind: 'mesh_area', min: area.min, max: area.max })) {
      refuse(`Not the area the bed mesh probes: ${line}`);
    }
    return true;
  }
  const load = MESH_LOAD_LINE.exec(line);
  if (load !== null) {
    const [, profile = ''] = load;
    if (!(printer.meshProfiles ?? []).includes(profile)) {
      refuse(`The printer holds no mesh profile ${profile}`);
    }
    return true;
  }
  return false;
}

/**
 * Checks a line of the bed measurement command being sent; true when it is one and the whole
 * command parses, false when the line is not of the command. Comes before the fixed lines, so a
 * bare `BED_MESH_CALIBRATE` in the command is refused even though it passes on its own.
 */
function checkMeasureLine(line: string, printer: GuardedPrinter): boolean {
  const command = printer.measureCommand;
  if (command === undefined || !command.includes(line)) return false;
  const parsed = parseMeasurementCommand(command.join('\n'));
  if (!parsed.ok) refuse(`Not a bed measurement command (${parsed.problem}): ${line}`);
  return true;
}

/** Checks a line that sets the spool of a tool; false when it is no such line. */
function checkToolSpoolLine(line: string, printer: GuardedPrinter): boolean {
  const match = TOOL_SPOOL_LINE.exec(line);
  if (match === null) return false;
  const macro = `T${match[1] ?? match[2]}`;
  if (!macroListed(printer, macro)) refuse(`The printer has no macro ${macro}`);
  return true;
}

/** Checks a line that sets a variable of the farm's own macro; false when it is no such line. */
function checkFarmVariableLine(line: string, printer: GuardedPrinter): boolean {
  if (!line.startsWith('SET_GCODE_VARIABLE ')) return false;
  const [, macro = ''] = FARM_VARIABLE_LINE.exec(line) ?? [];
  if (macro === '') refuse(`Not a variable of the farm's own macro: ${line}`);
  if (!macroListed(printer, macro)) refuse(`The printer has no macro ${macro}`);
  return true;
}

/**
 * Checks a line that runs a macro the printer listed; true when it is one and passes, false when
 * the line is no listed macro at all. A bare name passes; parameters pass only as `printer.binding`
 * names them. Called after the built-in steps, so a printer that overrides a built-in command with
 * a macro of the same name (`rename_existing`) still has that command's line checked as the
 * built-in.
 */
function checkMacroLine(line: string, printer: GuardedPrinter): boolean {
  const words = line.split(' ');
  const [name = '', ...params] = words;
  const binding = printer.binding;
  if (!MACRO_LINE.test(name) || !macroListed(printer, name)) return false;
  if (params.length === 0) return true;
  if (binding === undefined || binding.macro.toLowerCase() !== name.toLowerCase()) {
    refuse(`${name} takes no parameters`);
  }
  const seen = new Set<string>();
  for (const param of params) {
    const [, key = '', value = ''] = PARAM.exec(param) ?? [];
    if (seen.has(key)) refuse(`${name} takes ${key} once`);
    seen.add(key);
    const number = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
    if (key !== '' && key === binding.toolParam) {
      if (!(Number.isInteger(number) && number >= 0 && number < (printer.tools ?? 0))) {
        refuse(`The printer has no tool ${value}`);
      }
    } else if (key !== '' && key === binding.tempParam) {
      if (Number.isNaN(number)) refuse(`${value} is not a temperature`);
    } else {
      refuse(`${name} takes no parameter ${key || param}`);
    }
  }
  if (binding.tempParam !== null) {
    const temp = params.find((param) => param.startsWith(`${binding.tempParam}=`));
    if (temp !== undefined) {
      const tool = params.find((param) => param.startsWith(`${binding.toolParam}=`));
      const index = tool === undefined ? 0 : Number(tool.split('=')[1]);
      const maxTempC = toolMaxTemp(printer, index);
      const valueC = Number(temp.split('=')[1]);
      if (maxTempC === undefined || valueC > maxTempC) {
        refuse(`${valueC} °C is above the limit of tool ${index}`);
      }
    }
  }
  return true;
}

/** Refuses a path that could leave `gcodes`. */
function checkInsideGcodes(path: string): void {
  const parts = path.split('/');
  if (parts.some((part) => part === '..' || part === '.' || part === '') || path.includes('\\')) {
    refuse(`Not a path under gcodes: ${path}`);
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Where Fluidd keeps the camera it shows on a printer (cameras in other apps spec, section 5). */
export const FLUIDD_NAMESPACE = 'fluidd';
export const FLUIDD_CAMERA_KEY = 'webcams.activeWebcam';

/** The fields of a webcam entry the farm writes; anything else is refused. */
const FARM_WEBCAM_FIELDS: ReadonlySet<string> = new Set([
  'uid',
  'name',
  'service',
  'enabled',
  'stream_url',
  'snapshot_url',
  'rotation',
  'flip_horizontal',
  'flip_vertical',
  'aspect_ratio',
]);

function isFarmWebcam(uid: unknown, printer: GuardedPrinter | undefined): boolean {
  return typeof uid === 'string' && printer?.farmWebcamUids?.has(uid) === true;
}

/**
 * A webcam entry the farm writes (ADR 0023): both URLs are its camera feeds, the fields are the
 * ones it knows, and a uid names an entry the farm wrote.
 */
function checkFarmWebcam(
  values: Record<string, unknown>,
  printer: GuardedPrinter | undefined,
): void {
  const unknown = Object.keys(values).filter((field) => !FARM_WEBCAM_FIELDS.has(field));
  if (unknown.length > 0) refuse(`A farm webcam entry has no ${unknown.join(', ')}`);
  const url = (value: unknown) => (typeof value === 'string' ? feedKeyOf(value) : null);
  if (url(values.stream_url) === null || url(values.snapshot_url) === null) {
    refuse("A farm webcam entry points at the farm's camera feeds only");
  }
  if (typeof values.name !== 'string' || values.name.trim() === '') {
    refuse('A farm webcam entry needs a name');
  }
  if (values.uid !== undefined && !isFarmWebcam(values.uid, printer)) {
    refuse('Only a webcam entry the farm wrote is changed');
  }
  if (values.service !== undefined && values.service !== 'mjpegstreamer') {
    refuse('A farm webcam entry is an mjpegstreamer');
  }
  const rotation = values.rotation;
  if (
    rotation !== undefined &&
    rotation !== 0 &&
    rotation !== 90 &&
    rotation !== 180 &&
    rotation !== 270
  ) {
    refuse('A rotation is 0, 90, 180 or 270');
  }
  for (const flag of ['enabled', 'flip_horizontal', 'flip_vertical']) {
    if (values[flag] !== undefined && typeof values[flag] !== 'boolean')
      refuse(`${flag} is true or false`);
  }
  const ratio = values.aspect_ratio;
  if (
    ratio !== undefined &&
    (typeof ratio !== 'string' || !/^\d+(\.\d+)?:\d+(\.\d+)?$/.test(ratio))
  ) {
    refuse('An aspect ratio is W:H');
  }
}

export function createWriteGuard(): WriteGuard {
  return {
    gcode(lines, printer) {
      if (lines.length === 0) refuse('No G-code to send');
      if (lines.length > 1 && lines.at(-1) === WAIT_LINE) {
        checkMoveBeforeWait(lines.slice(0, -1), printer);
        return;
      }
      if (checkForceMove(lines, printer)) return;
      for (const line of lines) {
        // First: a line of the measurement command passes only as part of the whole command,
        // never as one of the steps below that it may look like.
        if (checkMeasureLine(line, printer)) continue;
        if (line === 'SAVE_CONFIG') {
          if (printer.job == null || !IDLE_JOBS.has(printer.job)) {
            refuse('SAVE_CONFIG is sent only while nothing prints');
          }
          continue;
        }
        if (FORBIDDEN.test(line)) refuse(`Refusing ${line}`);
        // The built-in steps come before the macros: a printer may override a built-in command
        // with a macro of the same name, and the line is still checked as the built-in.
        if (FIXED_LINES.has(line)) continue;
        if (checkHeaterLine(line, printer)) continue;
        if (checkBedLine(line, printer)) continue;
        if (checkControlLine(line, printer)) continue;
        if (checkLightLine(line, printer)) continue;
        if (checkMacroLine(line, printer)) continue;
        if (checkToolSpoolLine(line, printer)) continue;
        if (checkFarmVariableLine(line, printer)) continue;
        refuse(`Not a typed step: ${line}`);
      }
    },

    rpc(method, params, printer) {
      if ((READ_ONLY_METHODS as readonly string[]).includes(method)) return;
      const values = record(params);
      if (method === 'server.spoolman.get_spool_id') return;
      if (method === 'server.spoolman.post_spool_id') {
        const { spool_id: id, ...rest } = values;
        const known = Object.keys(rest).length === 0;
        // No spool_id at all clears the printer's active spool (M2a plan R34).
        if (known && !('spool_id' in values)) return;
        if (known && typeof id === 'number' && Number.isInteger(id) && id > 0) return;
        refuse('post_spool_id takes a numeric spool_id, or nothing to clear the spool');
      }
      if (method === 'server.spoolman.proxy') {
        const { path, query, use_v2_response: v2, request_method: verb, ...rest } = values;
        const safePath = typeof path === 'string' && /^\/v1\/spool(\/\d+)?$/.test(path);
        const safeQuery =
          query === undefined || (typeof query === 'string' && /^[A-Za-z0-9_=&.-]*$/.test(query));
        const known =
          Object.keys(rest).length === 0 && (v2 === undefined || typeof v2 === 'boolean');
        if (verb === 'GET' && safePath && safeQuery && known) return;
        refuse('The Spoolman proxy takes only GET under /v1/spool, with no body');
      }
      if (method === 'machine.device_power.post_device') {
        const { device, action, ...rest } = values;
        const devices = printer?.lights?.devices ?? [];
        if (typeof device !== 'string' || !devices.includes(device)) {
          refuse(`The printer has no power device ${String(device)}`);
        }
        if (!SWITCH_ACTIONS.has(action) || Object.keys(rest).length > 0) {
          refuse('A power device takes only action on or off');
        }
        return;
      }
      if (method === 'machine.wled.post_strip') {
        const { strip, action, brightness, ...rest } = values;
        const strips = printer?.lights?.strips ?? [];
        if (typeof strip !== 'string' || !strips.includes(strip)) {
          refuse(`The printer has no WLED strip ${String(strip)}`);
        }
        const brightnessOk =
          brightness === undefined ||
          (typeof brightness === 'number' &&
            Number.isInteger(brightness) &&
            brightness >= 1 &&
            brightness <= 255);
        if (!SWITCH_ACTIONS.has(action) || !brightnessOk || Object.keys(rest).length > 0) {
          refuse('A WLED strip takes only action on or off and a brightness from 1 to 255');
        }
        return;
      }
      if (method === 'server.webcams.post_item') {
        checkFarmWebcam(values, printer);
        return;
      }
      if (method === 'server.webcams.delete_item') {
        const { uid, ...rest } = values;
        if (Object.keys(rest).length > 0 || !isFarmWebcam(uid, printer)) {
          refuse('Only a webcam entry the farm wrote is removed');
        }
        return;
      }
      if (method === 'server.database.get_item' || method === 'server.database.post_item') {
        const { namespace, key, value, ...rest } = values;
        const fluiddCamera = namespace === FLUIDD_NAMESPACE && key === FLUIDD_CAMERA_KEY;
        const valueOk =
          method === 'server.database.get_item' ? value === undefined : typeof value === 'string';
        if (!fluiddCamera || !valueOk || Object.keys(rest).length > 0) {
          refuse('Only the camera Fluidd shows is read or written in the database');
        }
        return;
      }
      if (method === 'printer.print.start') {
        const { filename, ...rest } = values;
        if (Object.keys(rest).length > 0) refuse('A print start takes only a filename');
        if (typeof filename !== 'string' || !printer?.recordedPaths?.has(filename)) {
          refuse(`The manager never recorded ${String(filename)} on this printer`);
        }
        return;
      }
      if (
        method === 'printer.print.resume' ||
        method === 'printer.print.pause' ||
        method === 'printer.print.cancel'
      ) {
        if (Object.keys(values).length > 0) refuse(`${method} takes no parameters`);
        return;
      }
      if (method === 'printer.emergency_stop') {
        if (Object.keys(values).length > 0) refuse('An emergency stop takes no parameters');
        return;
      }
      if (method === 'printer.restart' || method === 'printer.firmware_restart') {
        if (Object.keys(values).length > 0) refuse('A restart takes no parameters');
        const stopped = printer?.klippy === 'shutdown' || printer?.klippy === 'error';
        const runs = printer?.klippy === 'ready' || printer?.klippy === 'startup';
        const interrupts = method === 'printer.firmware_restart' && printer?.interrupt === true;
        const job = printer?.job ?? null;
        const free =
          printer?.free === true &&
          printer.klippy === 'ready' &&
          job !== null &&
          job !== 'printing' &&
          job !== 'paused';
        if (!stopped && !(runs && interrupts) && !free) {
          refuse('Only a Klipper in shutdown or error is restarted');
        }
        return;
      }
      refuse(`Refusing ${method}`);
    },

    upload(path, root, checked) {
      if (root !== 'gcodes') refuse(`Uploads go to the gcodes root, not ${root}`);
      if (path !== checked) refuse(`Nobody checked the path ${path}`);
      checkInsideGcodes(path);
    },

    configUpload(name) {
      if (name !== FARM_CONFIG_FILE)
        refuse(`The farm writes no config file but ${FARM_CONFIG_FILE}`);
    },

    move(from, to, recordedPaths) {
      if (!recordedPaths.has(from)) refuse(`The manager never recorded ${from}`);
      checkInsideGcodes(from);
      checkInsideGcodes(to);
    },

    remove(path, recordedPaths) {
      if (!recordedPaths.has(path)) refuse(`The manager never recorded ${path}`);
      checkInsideGcodes(path);
    },

    cleanUp(path, checked) {
      if (path !== checked) refuse(`Nobody checked the path ${path}`);
      checkInsideGcodes(path);
      if (!mayDelete(path)) refuse(`Not a print file the manager may delete: ${path}`);
    },
  };
}
