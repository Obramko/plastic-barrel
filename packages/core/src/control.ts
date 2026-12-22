import type { ControlVia, PrinterMode, PrinterRuntime } from './printer.ts';

/** An axis a person moves the toolhead along. */
export type MoveAxis = 'X' | 'Y' | 'Z';

/**
 * The distances a person moves the toolhead by, in millimetres, either way (spec 2.6). Klipper
 * refuses a move on an axis that is not homed or out of its range itself.
 */
export const MOVE_STEPS_MM: Readonly<Record<MoveAxis, readonly number[]>> = {
  X: [0.1, 1, 10, 50],
  Y: [0.1, 1, 10, 50],
  Z: [0.1, 1, 10],
};

/** How fast a person's move runs, in millimetres a minute. */
export const MOVE_FEED_MM_MIN: Readonly<Record<MoveAxis, number>> = { X: 6000, Y: 6000, Z: 600 };

/** The fastest move the printer takes from the farm, in millimetres a minute. */
export const MAX_MOVE_FEED_MM_MIN: Readonly<Record<MoveAxis, number>> = {
  X: 12_000,
  Y: 12_000,
  Z: 1200,
};

/** The steps of one babystep, in millimetres, either way (spec 2.6). */
export const BABYSTEP_STEPS_MM: readonly number[] = [0.01, 0.025, 0.05];

/** The largest Z offset babysteps build up over one print, in millimetres, either way. */
export const MAX_BABYSTEP_TOTAL_MM = 1;

/** Whether a distance is one of the move steps of an axis, either way. */
export function isMoveStep(axis: MoveAxis, distanceMm: number): boolean {
  return MOVE_STEPS_MM[axis].includes(Math.abs(distanceMm));
}

/**
 * The distances an axis that is not homed moves by, in millimetres, with their direction. Nothing
 * stops such a move at the end of the axis, so towards the bed (Z below 0) it goes 1 mm at most.
 */
export const FORCE_MOVE_STEPS_MM: Readonly<Record<MoveAxis, readonly number[]>> = {
  X: [-10, -1, -0.1, 0.1, 1, 10],
  Y: [-10, -1, -0.1, 0.1, 1, 10],
  Z: [-1, -0.1, 0.1, 1, 10],
};

/** How fast an axis that is not homed moves, in mm/s, and how hard it speeds up, in mm/s². */
export const FORCE_MOVE_MM_S: Readonly<Record<MoveAxis, number>> = { X: 10, Y: 10, Z: 5 };
export const FORCE_MOVE_ACCEL_MM_S2 = 100;

/** Whether a distance is one an axis that is not homed moves by, with its direction. */
export function isForceMoveStep(axis: MoveAxis, distanceMm: number): boolean {
  return FORCE_MOVE_STEPS_MM[axis].includes(distanceMm);
}

/**
 * Why a printer cannot move an axis that is not homed, which goes motor by motor: `two_heads` share
 * the axis, `several_motors` pull its belt together, or the farm does not know which motors move it
 * (`unknown_kinematics`).
 */
export type ForceMoveBlock = 'two_heads' | 'several_motors' | 'unknown_kinematics';

/** What a printer's config says about moving axes that are not homed. */
export interface ForceMoveOffer {
  /** Whether Klipper has the command: `enable_force_move` in `[force_move]`. */
  enabled: boolean;
  axes: Record<MoveAxis, ForceMoveBlock | null>;
}

/** Whether an adjustment is one of the babystep steps, either way. */
export function isBabystep(adjustMm: number): boolean {
  return BABYSTEP_STEPS_MM.includes(Math.abs(adjustMm));
}

/** Everything a person does to a printer from the farm (spec section 1), the emergency stop aside. */
export const CONTROL_ACTIONS = [
  'pause',
  'resume',
  'cancel',
  'set_heater',
  'set_fan',
  'cool_down',
  'babystep',
  'move',
  'force_move',
  'home',
  'motors_off',
  'load_filament',
  'unload_filament',
  'cold_pull',
  'level',
  'bed_mesh',
  'screws_tilt',
  'save_config',
  'macro',
  'exclude_object',
  'console',
] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** The actions on a print; they leave the printer's mode as it is (spec 3.1). */
const PRINT_ACTIONS: ReadonlySet<ControlAction> = new Set([
  'pause',
  'resume',
  'cancel',
  'exclude_object',
]);

export function isPrintAction(action: ControlAction): boolean {
  return PRINT_ACTIONS.has(action);
}

/**
 * Why an action is refused now: the printer is `offline`, Klipper is `not_ready`, a print start
 * holds the printer (`start_in_progress`), the printer waits for a check (`needs_check`), or the
 * job is `printing`, `paused` or has `no_print` for an action that needs one.
 */
export type ControlRefusal =
  | 'offline'
  | 'not_ready'
  | 'start_in_progress'
  | 'needs_check'
  | 'printing'
  | 'paused'
  | 'no_print';

/** What the rules read of a printer. */
export interface ControlView {
  snapshot: { connection: string; klippy: string | null; job: { state: string } };
  needsCheck: { reason: string } | null;
  /** Whether a print start holds the printer now. */
  startInProgress: boolean;
}

type JobKind = 'printing' | 'paused' | 'idle';

/** The job states each action takes (spec 2.1, 2.2). */
const TAKES: Readonly<Record<ControlAction, readonly JobKind[]>> = {
  pause: ['printing'],
  resume: ['paused'],
  cancel: ['printing', 'paused'],
  set_heater: ['printing', 'paused', 'idle'],
  set_fan: ['printing', 'paused', 'idle'],
  cool_down: ['paused', 'idle'],
  babystep: ['printing', 'paused'],
  move: ['paused', 'idle'],
  force_move: ['idle'],
  home: ['idle'],
  motors_off: ['idle'],
  load_filament: ['paused', 'idle'],
  unload_filament: ['paused', 'idle'],
  cold_pull: ['paused', 'idle'],
  level: ['idle'],
  bed_mesh: ['idle'],
  screws_tilt: ['idle'],
  save_config: ['idle'],
  macro: ['idle'],
  exclude_object: ['printing', 'paused'],
  // What goes during a print is decided line by line (`consoleRefusal`).
  console: ['printing', 'paused', 'idle'],
};

/**
 * The actions a printer that waits for a check does not take (spec 2.4). Measuring the bed screws is
 * not one: turning them is work with hands at the printer, part of checking it (bed screws 4.2).
 */
const NOT_WHILE_CHECKED: ReadonlySet<ControlAction> = new Set([
  'macro',
  'level',
  'bed_mesh',
  'save_config',
]);

function jobKind(state: string): JobKind {
  return state === 'printing' || state === 'paused' ? state : 'idle';
}

/**
 * Why `action` is refused on the printer now, or null when it is allowed (spec section 2). A
 * printer out of service takes everything. Whether the server may write to the printer at all is
 * the caller's to check.
 */
export function controlRefusal(view: ControlView, action: ControlAction): ControlRefusal | null {
  const { snapshot } = view;
  if (snapshot.connection !== 'online' || snapshot.klippy === null) return 'offline';
  if (snapshot.klippy !== 'ready') {
    return snapshot.klippy === 'disconnected' ? 'offline' : 'not_ready';
  }
  if (view.startInProgress) return 'start_in_progress';
  const kind = jobKind(snapshot.job.state);
  if (!TAKES[action].includes(kind)) return kind === 'idle' ? 'no_print' : kind;
  if (view.needsCheck !== null && NOT_WHILE_CHECKED.has(action)) return 'needs_check';
  return null;
}

/** Every action with its refusal now, or null where it is allowed. */
export function controlState(view: ControlView): Record<ControlAction, ControlRefusal | null> {
  return Object.fromEntries(
    CONTROL_ACTIONS.map((action) => [action, controlRefusal(view, action)]),
  ) as Record<ControlAction, ControlRefusal | null>;
}

/**
 * Why a babystep of `adjustMm` on top of the Z offset `totalMm` is refused, or null: it must be a
 * step of the list and keep the total within `MAX_BABYSTEP_TOTAL_MM` (spec 2.6).
 */
export function babystepRefusal(
  totalMm: number,
  adjustMm: number,
): 'not_a_step' | 'too_far' | null {
  if (!isBabystep(adjustMm)) return 'not_a_step';
  const next = Math.round((totalMm + adjustMm) * 1000) / 1000;
  return Math.abs(next) > MAX_BABYSTEP_TOTAL_MM ? 'too_far' : null;
}

/**
 * The macro or command a maintenance action runs, set on the catalogue scale (spec 6.1), with the
 * names of its temperature and tool parameters when it takes them.
 */
export interface MacroBinding {
  command: string;
  tempParam?: string;
  toolParam?: string;
}

/** The maintenance actions that run a bound macro or the printer's own command. */
export type MaintenanceAction =
  | 'load_filament'
  | 'unload_filament'
  | 'level'
  | 'bed_mesh'
  | 'screws_tilt'
  | 'cold_pull';

/** What a printer offers for maintenance, as its adapter last read it. */
export interface MaintenanceObjects {
  /** The `gcode_macro` names the printer lists. */
  macros: readonly string[];
  /** The printer's levelling command; null without one. */
  levelling: 'Z_TILT_ADJUST' | 'QUAD_GANTRY_LEVEL' | null;
  /** Whether the printer keeps a bed mesh. */
  bedMesh: boolean;
  /** Whether the printer measures its bed screws (`[screws_tilt_adjust]`). */
  screwsTilt: boolean;
}

/** The binding that applies to one action on one printer. */
export interface ResolvedBinding {
  command: string;
  tempParam: string | null;
  toolParam: string | null;
  /** `setting` when the catalogue set it, `printer` when it is the printer's own default (6.2). */
  from: 'setting' | 'printer';
  /** Whether the printer has the command: a macro it lists, or its own levelling or mesh. */
  present: boolean;
}

/** The commands a printer runs by itself rather than as macros. */
const BUILT_IN = new Set([
  'Z_TILT_ADJUST',
  'QUAD_GANTRY_LEVEL',
  'BED_MESH_CALIBRATE',
  'SCREWS_TILT_CALCULATE',
]);

function hasCommand(printer: MaintenanceObjects, command: string): boolean {
  const upper = command.toUpperCase();
  if (upper === 'BED_MESH_CALIBRATE') return printer.bedMesh;
  if (upper === 'SCREWS_TILT_CALCULATE') return printer.screwsTilt;
  if (BUILT_IN.has(upper)) return printer.levelling === upper;
  return printer.macros.some((macro) => macro.toUpperCase() === upper);
}

/**
 * Whether a resolved binding runs the printer's own levelling or mesh command rather than a macro:
 * a built-in command with no parameters.
 */
export function isBuiltInCommand(
  binding: Pick<ResolvedBinding, 'command' | 'tempParam' | 'toolParam'>,
): boolean {
  return (
    BUILT_IN.has(binding.command.toUpperCase()) &&
    binding.tempParam === null &&
    binding.toolParam === null
  );
}

/** The printer's own command for an action when nothing is bound (spec 6.2); null for none. */
function defaultCommand(action: MaintenanceAction, printer: MaintenanceObjects): string | null {
  switch (action) {
    case 'load_filament':
      return hasCommand(printer, 'LOAD_FILAMENT') ? 'LOAD_FILAMENT' : null;
    case 'unload_filament':
      return hasCommand(printer, 'UNLOAD_FILAMENT') ? 'UNLOAD_FILAMENT' : null;
    case 'level':
      return printer.levelling;
    case 'bed_mesh':
      return printer.bedMesh ? 'BED_MESH_CALIBRATE' : null;
    case 'screws_tilt':
      return printer.screwsTilt ? 'SCREWS_TILT_CALCULATE' : null;
    case 'cold_pull':
      return null;
  }
}

/**
 * The binding of a maintenance action on a printer: the catalogue's when set, else the printer's
 * own command (spec 6.2), else null, when the action has no button. A cold pull without a binding
 * is null too: the person is led through its steps instead (6.5).
 */
export function resolveBinding(
  action: MaintenanceAction,
  setting: MacroBinding | null,
  printer: MaintenanceObjects,
): ResolvedBinding | null {
  if (setting !== null) {
    return {
      command: setting.command,
      tempParam: setting.tempParam ?? null,
      toolParam: setting.toolParam ?? null,
      from: 'setting',
      present: hasCommand(printer, setting.command),
    };
  }
  const command = defaultCommand(action, printer);
  return command === null
    ? null
    : { command, tempParam: null, toolParam: null, from: 'printer', present: true };
}

/** Macros that have their own buttons or must not run alone (spec 7.2). */
const HIDDEN_MACROS: ReadonlySet<string> = new Set([
  'PRINT_START',
  'PRINT_END',
  'START_PRINT',
  'END_PRINT',
  'PAUSE',
  'RESUME',
  'CANCEL_PRINT',
  'SAVE_CONFIG',
]);

function hiddenMacro(name: string): boolean {
  return name.startsWith('_') || HIDDEN_MACROS.has(name.toUpperCase());
}

/** A macro of the printer as the allow-list shows it. */
export interface MacroEntry {
  name: string;
  description: string | null;
}

/** The macros a person may put on the allow-list: every one the printer lists but the hidden ones. */
export function macroCandidates(macros: readonly MacroEntry[]): MacroEntry[] {
  return macros.filter((macro) => !hiddenMacro(macro.name));
}

/**
 * The allowed macros a person is offered, in the order of the list, without the hidden ones; each
 * says whether the printer still has it (spec 7.4).
 */
export function offeredMacros(
  allowed: readonly string[],
  macros: readonly MacroEntry[],
): Array<MacroEntry & { present: boolean }> {
  return allowed
    .filter((name) => !hiddenMacro(name))
    .map((name) => {
      const found = macros.find((macro) => macro.name.toUpperCase() === name.toUpperCase());
      return found === undefined
        ? { name, description: null, present: false }
        : { name: found.name, description: found.description, present: true };
    });
}

/** Who acts on a printer from the farm. */
export interface ControlActor {
  userId: string | null;
  name: string | null;
  via: ControlVia;
}

/**
 * The runtime after a person acts on a printer (spec 3.1 to 3.3). The first control or maintenance
 * action on a printer in auto with no job switches it to manual and keeps who did it; a later one on
 * a printer switched this way moves `lastControlAt`. A print action, an action on a print that runs
 * or is paused, a printer out of service and one a person put in manual are left as they are.
 */
export function takeForControl(
  runtime: PrinterRuntime,
  jobState: string,
  actor: ControlActor,
  action: ControlAction,
  at: Date,
): PrinterRuntime {
  if (isPrintAction(action) || jobKind(jobState) !== 'idle') return runtime;
  if (runtime.mode === 'auto') {
    return {
      ...runtime,
      mode: 'manual',
      manualBy: { ...actor, action, since: at, reminded: false },
      lastControlAt: at,
    };
  }
  if (runtime.mode === 'manual' && runtime.manualBy !== null) {
    return { ...runtime, lastControlAt: at };
  }
  return runtime;
}

/**
 * One step of the reminder of a printer left in manual (spec 3.4). `open` says whether the reminder
 * is open now, `jobActive` whether a print runs or is paused, `thresholdMin` the printer's
 * `manualReminderMin` (0 turns it off). `remind` asks the caller to mark the switch reminded, so the
 * reminder never comes twice for one switch; a print start marks it too.
 */
export function stepManualReminder(input: {
  mode: PrinterMode;
  manualBy: PrinterRuntime['manualBy'];
  lastControlAt: Date | null;
  jobActive: boolean;
  open: boolean;
  now: Date;
  thresholdMin: number;
}): { action: 'open' | 'close' | null; remind: boolean } {
  const { manualBy, open } = input;
  const close = open ? 'close' : null;
  if (input.mode !== 'manual' || manualBy === null) return { action: close, remind: false };
  if (input.jobActive) return { action: close, remind: !manualBy.reminded };
  if (input.thresholdMin === 0) return { action: close, remind: false };
  if (manualBy.reminded) return { action: null, remind: false };
  const from = input.lastControlAt ?? manualBy.since;
  const due = input.now.getTime() - from.getTime() >= input.thresholdMin * 60_000;
  return due ? { action: 'open', remind: true } : { action: null, remind: false };
}
