import type { BedPoint } from './bed.ts';
import type { BedMeshReading } from './bed-level.ts';
import type { Camera, FarmWebcam, FarmWebcamWrite } from './camera.ts';
import type { ConsoleCommandHelp, ConsoleLine } from './console.ts';
import type { ForceMoveOffer, MoveAxis } from './control.ts';
import type { HostInfo, PrinterFile } from './host.ts';
import type { ResolvedLight } from './light/light.ts';
import type { LightDriver } from './light/runner.ts';
import type { ConnectionState, PrinterSnapshot, PrinterTrail } from './printer.ts';
import type { LiveVariable } from './printer-config/file.ts';
import type { FarmConfigFacts } from './printer-config/state.ts';
import type { CheckedUploadPath, GcodeEntry, GcodeFolderFile } from './printing/placement.ts';
import type { CheckedDeletePath } from './printing/storage-cleanup.ts';
import type { NamedSpoolCorrection } from './production/spoolman.ts';
import type { ScrewResult, ScrewsTiltConfig } from './screws.ts';
import type { TemperatureSeries } from './temperatures.ts';

/** `klipper` restarts the host's program, `firmware` also resets the printer's boards. */
export type KlipperRestartKind = 'klipper' | 'firmware';

/** Features a printer may or may not offer; adapters find them by probing the printer (spec 5.2.3). */
export type Capability =
  | 'status'
  | 'heater_power'
  | 'console_respond'
  | 'exclude_object'
  | 'webcams'
  | 'spoolman'
  /** The printer keeps a history of its jobs that can be read back (Moonraker's `history` component). */
  | 'job_history'
  | 'filament_sensor'
  | 'filament_motion_sensor'
  /** The printer has a `bed_mesh` section, so it keeps a mesh of its bed. */
  | 'bed_mesh'
  /** The printer has a probe (a probe, BLTouch, Smart Effector, Beacon, Cartographer, Scanner, eddy-current or load-cell section) to measure its bed. */
  | 'bed_probe'
  /** The printer has a `screws_tilt_adjust` section, so it measures how far each bed screw is off. */
  | 'screws_tilt';

export type AdapterEvent =
  | { type: 'snapshot'; snapshot: PrinterSnapshot }
  | { type: 'console'; line: string }
  | { type: 'capabilities'; capabilities: ReadonlySet<Capability> }
  /**
   * Every camera the printer lists, sent after a connection and whenever the list changes. The
   * entries the farm wrote itself (cameras in other apps spec, section 7) come apart, as
   * `farmWebcams`, and never as cameras.
   */
  | { type: 'cameras'; cameras: Camera[]; farmWebcams: FarmWebcam[] }
  /**
   * Recent temperatures the printer kept itself, one value every `intervalS` seconds, the last one
   * taken now. Sent after a connection so the history has no hole where the manager was away.
   */
  | { type: 'temperature_history'; intervalS: number; series: TemperatureSeries[] }
  /**
   * The printer's bed mesh changed after the adapter had read it: a new mesh was probed, a profile
   * was loaded or the mesh was cleared (an empty matrix). The mesh a connection finds is not an event.
   * `reading.savedProfiles` holds the profiles the printer had saved before the mesh changed, so a
   * new mesh is told from a profile that was loaded.
   */
  | { type: 'bed_mesh'; reading: BedMeshReading }
  /**
   * The spool the printer's Spoolman has active, sent after a connection and whenever it changes;
   * null when none is active. Sent only by a printer that has Spoolman. While Spoolman cannot be
   * reached nothing is sent, so the last spool stays the one to go by.
   */
  | { type: 'spool'; spool: SpoolReading | null }
  /**
   * The spool of each tool as `toolSpools` reads it, sent after a connection and whenever one
   * changes, whoever changed it. Sent only by a printer that has Spoolman; empty when it has no
   * tool macros.
   */
  | { type: 'tool_spools'; spools: Record<number, string | null> };

/** How a job in a printer's history stands; the names are Moonraker's. */
export type HistoryJobStatus =
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'error'
  | 'klippy_shutdown'
  | 'klippy_disconnect'
  | 'interrupted'
  | 'server_exit'
  /** A status this code does not know, such as one a later Moonraker adds. */
  | 'unknown';

/** One job in a printer's own history, as the printer reports it. */
export interface HistoryJob {
  jobId: string;
  /** The path the job printed, relative to the printer's G-code folder. */
  filename: string;
  status: HistoryJobStatus;
  startedAt: Date;
  /** Null while the job runs, or when the printer never saw it end. */
  endedAt: Date | null;
  /** How long the job printed, in seconds, pauses left out (Moonraker's `print_duration`); null when unknown. */
  printDurationS: number | null;
  /** Filament the job extruded, in millimetres (Moonraker's `filament_used`); null when unknown. */
  filamentMm: number | null;
  /**
   * Spoolman's ids of every spool set during the job, as text (Moonraker's `spool_ids` auxiliary
   * data); null when the entry has none, as without Spoolman.
   */
  spoolIds: string[] | null;
}

/** The active spool as Spoolman describes it. */
export interface SpoolReading {
  /** Spoolman's id of the spool. */
  id: string;
  /** Spoolman's id of the spool's filament; null when Spoolman does not say. */
  filamentId: string | null;
  /** The filament's material, such as `PLA`; empty when Spoolman has none. */
  material: string;
  /** The filament's colour as Spoolman keeps it (hex digits without `#`); empty when it has none. */
  colour: string;
  /** Grams left on the spool; null when unknown, such as 0 g while a filament sensor sees filament. */
  remainingG: number | null;
  /** Grams on the spool when it was new; null when Spoolman does not say. */
  initialG: number | null;
  /** The filament's name in Spoolman; null when it has none. Left out where nobody read it. */
  filamentName?: string | null;
  /** The filament's maker in Spoolman; null when it has none. */
  vendor?: string | null;
  /** Grams left as Spoolman has them. Left out where `remainingG` is that number. */
  spoolmanG?: number | null;
  /** Why `remainingG` is not Spoolman's; null or left out while it is. An adapter never says. */
  correction?: NamedSpoolCorrection | null;
  /** Spoolman's `multi_color_hexes` as `#rrggbb` values; null for a single colour. */
  multiColourHexes?: string[] | null;
  /** Spoolman's `multi_color_direction`; null for a single colour. */
  multiColourKind?: 'coaxial' | 'longitudinal' | null;
  /** The spool's comment in Spoolman; null when it has none. */
  comment?: string | null;
}

/**
 * A spool as a printer's Spoolman identifies it: its id, its filament's id and when it was
 * registered, enough to tell whether the printer uses the farm's Spoolman (M2a plan R2a).
 */
export interface SpoolIdentity {
  id: string;
  filamentId: string | null;
  registeredAt: Date | null;
}

/** A spool as the printer's Spoolman lists it among the spools of one filament. */
export interface SpoolmanSpool extends SpoolReading {
  /** Whether nobody has printed from it yet: Spoolman has no first use and no used weight. */
  unused: boolean;
}

/**
 * What a printer offers as a light, read without changing anything (camera light spec, section 7):
 * its Klipper pins with whether each takes PWM, its LEDs with whether each takes a colour, its macros, and Moonraker's power
 * devices and WLED strips. A list is null when the printer has no such part (no `[power]`, no
 * `[wled]`), and empty when it has the part with nothing in it.
 */
export interface LightCandidates {
  pins: Array<{ name: string; pwm: boolean }>;
  /** LEDs with whether each takes a colour; one with a white channel alone does not. */
  leds: Array<{ name: string; colour: boolean }>;
  macros: string[];
  devices: Array<{ name: string; type: string; lockedWhilePrinting: boolean }> | null;
  strips: string[] | null;
}

/** A `gcode_macro` the printer lists, with the `description` its configuration gives it. */
export interface PrinterMacro {
  name: string;
  description: string | null;
}

/**
 * A macro bound to a maintenance action, and what it gets: a temperature under `tempParam` and a
 * tool under `toolParam`, each only when both the parameter and the value are given.
 */
export interface MacroCall {
  macro: string;
  tempParam?: string | null;
  tempC?: number;
  toolParam?: string | null;
  tool?: number;
}

/**
 * A fan a person may set (printer control spec 1.2): the part cooling fan (`fan`) or a
 * `fan_generic`, by its Klipper object name; fans Klipper runs by itself are not listed.
 */
export interface PrinterFan {
  id: string;
  kind: 'part' | 'generic';
  /** Its speed now, in whole per cent. */
  speedPct: number;
}

/** What the control tab reads of a printer now, asked of the printer in one query. */
export interface ControlReadings {
  /** Where the toolhead is, in millimetres; null until every axis is homed. */
  position: { X: number; Y: number; Z: number } | null;
  /** The axes Klipper has homed, such as `xyz`; empty when none. */
  homedAxes: string;
  /** The config sections a save would write (`configfile.save_config_pending_items`). */
  saveSections: string[];
}

/** The command a printer levels its gantry with. */
export type LevelCommand = 'Z_TILT_ADJUST' | 'QUAD_GANTRY_LEVEL';

/**
 * One step of a controlled bed measurement (bed level 5.3 to 5.5), typed so the adapter's write
 * guard checks each against the printer: heaters it listed, a point over its bed, the measurement
 * command as the setting allows it, and a profile it holds.
 */
export type BedStep =
  /**
   * Homes every axis unless the printer reports them all homed; with `always`, homes them even then,
   * so the printer takes its homing reference again at the temperature it has now.
   */
  | { kind: 'home'; always?: boolean }
  /** Sets each heater's target without waiting for it. */
  | { kind: 'heat'; heaters: Array<{ id: string; targetC: number }> }
  /** Moves the head over a point of the bed at a height, in mm. */
  | { kind: 'park'; x: number; y: number; z: number }
  /** Sends the measurement command of the setting, already parsed into lines. */
  | { kind: 'probe'; lines: readonly string[] }
  /** Removes the farm's profile and loads the profile that was active, or clears the mesh for null. */
  | { kind: 'restore'; profile: string | null }
  /** Sets each heater the run turned on to 0, then switches the motors off. */
  | { kind: 'off'; heaterIds: readonly string[] };

/** An object of a print as the printer defines it, in G-code coordinates and millimetres. */
export interface PrintObject {
  /** Its name, upper case as Klipper keeps it. */
  name: string;
  /** Its centre; null when the file gives none. */
  center: BedPoint | null;
  /** Its outline on the bed; null when the file gives none. */
  polygon: BedPoint[] | null;
}

/** The objects of the print on a printer now (Klipper's `exclude_object`). */
export interface PrintObjects {
  objects: PrintObject[];
  /** The names of the objects skipped so far. */
  excluded: string[];
  /** The name of the object it prints now; null between objects or with no print. */
  current: string | null;
}

/** One printer connection. Vendor details stay behind this interface (spec 5.2.2). */
export interface PrinterAdapter {
  start(): void;
  stop(): Promise<void>;
  /** Returns a function that removes the listener. */
  subscribe(listener: (event: AdapterEvent) => void): () => void;
  /** What the printer's host has reported about itself so far; asking it costs nothing. */
  hostInfo(): HostInfo;
  /**
   * What the printer can tell of what happened on it: its newest job, Klipper's restarts and its
   * config files, compared across a restart of the manager (spec 4.1.4). A mark it cannot read is
   * null; the call itself does not throw.
   */
  trail?(): Promise<PrinterTrail>;
  /**
   * The printer's configuration files, asked of the printer now. Rejects with a `PrinterFileError`
   * (`unavailable`) when it cannot be asked.
   */
  configFiles(): Promise<PrinterFile[]>;
  /**
   * One configuration file as text, read from the printer now and never written. Only a path that
   * `configFiles` lists is read, and only up to `maxBytes`; otherwise it rejects with a
   * `PrinterFileError`.
   */
  readConfigFile(path: string, maxBytes: number): Promise<string>;
  /**
   * The end of the log the printer's firmware host keeps, whole lines within its last `maxBytes`,
   * read now and never written. Rejects with a `PrinterFileError`, also when `signal` aborts.
   * Optional: only adapters of printers that serve such a log have it.
   */
  logEnd?(maxBytes: number, signal: AbortSignal): Promise<string>;
  /**
   * The bed mesh the printer holds now and the profiles it has saved, asked of the printer and never
   * changed. Null when the printer has no bed mesh; rejects when it cannot be asked.
   */
  bedMesh(): Promise<BedMeshReading | null>;
  /**
   * Makes a spool of the printer's Spoolman the active one. Rejects when the id is not a positive
   * whole number or the printer cannot be asked. Optional: only adapters of printers that can
   * have Spoolman offer it.
   */
  setSpool?(spoolId: string): Promise<void>;
  /**
   * Leaves the printer with no active spool in its Spoolman, so it has no known filament. Optional,
   * like `setSpool`.
   */
  clearSpool?(): Promise<void>;
  /**
   * The spools of the same filament as `spoolId` in the printer's Spoolman, archived ones left out,
   * asked and never changed. Rejects when Spoolman cannot be asked. Optional, like `setSpool`.
   */
  sameFilamentSpools?(spoolId: string): Promise<SpoolmanSpool[]>;
  /**
   * The spool of each tool as the printer keeps it, by tool number: the `spool_id` of its `T<n>` macro
   * or the value saved for it (M2b spec 6.2); null for a tool that has none. Empty on a printer
   * without such macros. A tool's spool is a convention of the printer's interfaces, not Moonraker's.
   */
  toolSpools?(): Promise<Record<number, string | null>>;
  /**
   * Puts a spool on one tool the way the printer's interfaces do, or takes the one it has off with
   * null, and answers what `toolSpools` reads then. The answer tells whether the printer kept it: a
   * tool whose macro has no place for a spool stays without one, and a macro may put its old spool
   * back. Rejects for a tool the printer does not have, or when it cannot be asked. Optional, like
   * `toolSpools`.
   */
  setToolSpool?(tool: number, spoolId: string | null): Promise<Record<number, string | null>>;
  /**
   * One spool as the printer's Spoolman knows it, asked and never changed; null when it has no such
   * spool. Rejects when Spoolman cannot be asked. Optional, like `setSpool`.
   */
  spoolmanSpool?(spoolId: string): Promise<SpoolIdentity | null>;
  /**
   * What the printer offers as a light, asked of it now. Rejects when it cannot be asked. Optional:
   * only adapters of printers that can switch lights offer it.
   */
  lightCandidates?(): Promise<LightCandidates>;
  /**
   * A driver that switches one of the printer's lights, or null when the light is of a kind this
   * printer does not drive (WLED over HTTP). Every command goes through the adapter's write guard.
   */
  lightDriver?(light: ResolvedLight): LightDriver | null;
  /**
   * Writes the farm's webcam entry for one camera (ADR 0023) and gives its uid; with a uid it
   * changes the farm entry of that uid and keeps the fields left out. Through the write guard.
   */
  writeFarmWebcam?(entry: FarmWebcamWrite): Promise<string>;
  /** Removes a webcam entry the farm wrote, by its uid, through the write guard. */
  deleteFarmWebcam?(uid: string): Promise<void>;
  /** The camera Fluidd shows on the printer, an entry's uid or `all`; null when it has none. */
  fluiddCamera?(): Promise<string | null>;
  /** Makes Fluidd show another camera on the printer: an entry's uid or `all`. */
  setFluiddCamera?(value: string): Promise<void>;
  /**
   * The files directly in one folder under the printer's `gcodes` root, `''` being the root; none
   * when the folder does not exist. Rejects with `PrinterFileError` when the printer cannot be asked.
   * Optional: only adapters of printers that keep files offer it.
   */
  gcodeDirectory?(dir: string): Promise<GcodeEntry[]>;
  /**
   * One folder under `gcodes` with what the printer read from its files, `''` being the root; one
   * folder, never the whole tree; empty when the folder does not exist. Rejects with
   * `PrinterFileError`. Optional, like `gcodeDirectory`.
   */
  gcodeFolder?(dir: string): Promise<{ folders: string[]; files: GcodeFolderFile[] }>;
  /**
   * Streams a file under `gcodes`, a thumbnail too, without holding it. Rejects with
   * `PrinterFileError`, `not_found` when the printer lacks it. Optional, like `gcodeDirectory`.
   */
  downloadGcode?(path: string): Promise<AsyncIterable<Uint8Array>>;
  /**
   * Renames a file the manager recorded to a path `placeFile` checked and answers the entry the
   * printer then lists. Rejects with `PrinterUploadError`. Optional, like `gcodeDirectory`.
   */
  moveGcode?(
    from: string,
    to: CheckedUploadPath,
    recordedPaths: ReadonlySet<string>,
  ): Promise<GcodeEntry>;
  /**
   * Deletes a file the manager recorded; a file that is not there is deleted already. Rejects with
   * `PrinterUploadError`, `in_use` when the printer prints it. Optional, like `gcodeDirectory`.
   */
  deleteGcode?(path: string, recordedPaths: ReadonlySet<string>): Promise<void>;
  /**
   * Every file under `gcodes` at any depth and the disk that holds them, read now. Rejects with
   * `PrinterFileError` when the printer cannot be asked. Optional, like `gcodeDirectory`.
   */
  gcodeStorage?(): Promise<{
    files: GcodeEntry[];
    disk: { totalBytes: number; usedBytes: number; freeBytes: number } | null;
  }>;
  /**
   * Deletes a print file that keeping space free chose (M2b spec 3.4), recorded or not; a file that is
   * not there is deleted already. Rejects with `PrinterUploadError`, `in_use` when the printer prints
   * it. Optional, like `gcodeDirectory`.
   */
  cleanUpGcode?(path: CheckedDeletePath): Promise<void>;
  /**
   * Streams a file to a path `placeFile` checked and answers the entry the printer then lists.
   * `open` is called once per try. Rejects with `PrinterUploadError`. Optional, like `gcodeDirectory`.
   */
  /**
   * Sets the target of each bed heater, through the write guard, without waiting for it. Rejects
   * when the guard refuses a target or the printer cannot be asked. Optional, like `gcodeDirectory`.
   */
  setBedTargets?(targets: Array<{ heater: string; targetC: number }>): Promise<void>;
  /** Switches every heater off, through the write guard. Optional, like `gcodeDirectory`. */
  heatersOff?(): Promise<void>;
  /**
   * Homes every axis unless the printer reports them all homed and no forced move went since, or
   * always with `always`, through the write guard; resolves once it is homed. Rejects with the printer's message when the homing fails. Optional, like
   * `gcodeDirectory`.
   */
  home?(options?: { always?: boolean }): Promise<void>;
  /** Takes a paused job on, as Resume on the printer's screen does. */
  resumePrint?(): Promise<void>;
  /**
   * Pauses the running job by the printer's own pause (its `PAUSE` macro when it has one). Rejects
   * with the printer's answer. The methods below go through the write guard; each is optional, like
   * `gcodeDirectory`, and rejects with the printer's answer when the printer refuses.
   */
  pausePrint?(): Promise<void>;
  /** Cancels the running or paused job. */
  cancelPrint?(): Promise<void>;
  /** Sets the target of one heater the printer listed, by the id of its readings, without waiting. */
  setHeaterTarget?(heater: string, targetC: number): Promise<void>;
  /** Moves the toolhead by a step of `MOVE_STEPS_MM`, relative to where it is. */
  move?(axis: MoveAxis, distanceMm: number): Promise<void>;
  /**
   * Whether the printer has forced moves, as Klipper's config said when it was last ready; null before
   * that and on a printer whose motors are no axes, such as a delta.
   */
  forceMoveOffer?(): ForceMoveOffer | null;
  /**
   * Moves an axis by a step of `MOVE_STEPS_MM` with Klipper's `FORCE_MOVE`, homed or not. Klipper
   * checks no limit, and neither the homed axes nor the position it holds change.
   */
  forceMove?(axis: MoveAxis, distanceMm: number): Promise<void>;
  /**
   * The last lines of the printer's console, oldest first, at most `count`: the commands every
   * program sent and what the printer said. Works while Klipper is not ready.
   */
  consoleLines?(count: number): Promise<ConsoleLine[]>;
  /** The commands the printer has a description of, macros included, by name. */
  consoleCommands?(): Promise<ConsoleCommandHelp[]>;
  /**
   * Sends what a person typed at the console as one script, as it is: the one G-code that does not
   * go through the write guard (ADR 0025). Resolves once Klipper ran it, however long that takes.
   * Klipper reports an unknown command on its console alone.
   */
  sendConsole?(script: string): Promise<void>;
  /** The target of every heater, asked of the printer now, by heater id. */
  heaterTargets?(): Promise<Record<string, number>>;
  /** Shifts the Z offset of the G-code by one babystep and moves the nozzle with it. */
  babystep?(adjustMm: number): Promise<void>;
  /** The Z offset the G-code runs with now, in millimetres; babysteps add up here. */
  zOffset?(): Promise<number>;
  /**
   * The objects the print defines, the ones skipped and the one printing now (Klipper's
   * `exclude_object`); null when the printer has no `[exclude_object]`.
   */
  printObjects?(): Promise<PrintObjects | null>;
  /** Skips an object of the print for the rest of it, by its name (`EXCLUDE_OBJECT`). */
  excludeObject?(name: string): Promise<void>;
  /**
   * Has a file that repeats its plate (Klipper's `[sdcard_loop]`) end after the pass under way
   * (`SDCARD_LOOP_DESIST`). A printer that does not know the command does nothing and does not say so.
   */
  endRepeats?(): Promise<void>;
  /** Switches the stepper motors off. */
  motorsOff?(): Promise<void>;
  /** Levels the gantry by the printer's own command. */
  level?(command: LevelCommand): Promise<void>;
  /** Probes a new bed mesh. */
  bedMeshCalibrate?(): Promise<void>;
  /**
   * Runs one step of a controlled bed measurement through the write guard; resolves once the
   * printer has done it. Rejects with the printer's message, or when the guard refuses the step.
   */
  runBedStep?(step: BedStep): Promise<void>;
  /**
   * Probes the bed over each levelling screw (`SCREWS_TILT_CALCULATE`, no parameters); resolves
   * once the printer has measured. The printer must be homed.
   */
  screwsTilt?(): Promise<void>;
  /** The printer's bed screws and their thread, as read when Klipper was last ready; null without. */
  screwsTiltConfig?(): ScrewsTiltConfig | null;
  /** The last screw measurement Klipper holds, asked of the printer now; empty when none. */
  screwsTiltResults?(): Promise<ScrewResult[]>;
  /** Writes the Z offset into the probe's or the endstop's position, for `saveConfig`. */
  applyZOffset?(source: 'probe' | 'endstop'): Promise<void>;
  /**
   * Saves the configuration Klipper holds and restarts Klipper; refused unless the job is idle.
   * Resolves once the printer took the command, before Klipper is back.
   */
  saveConfig?(): Promise<void>;
  /** Whether Klipper holds a change to its configuration that `saveConfig` would write. */
  savePending?(): Promise<boolean>;
  /** Runs a macro bound to a maintenance action, with its temperature and tool. */
  runBoundMacro?(call: MacroCall): Promise<void>;
  /**
   * Feeds `FEED_MM` of filament through the active nozzle; resolves once it is out. Klipper refuses
   * it on a nozzle too cold to extrude.
   */
  feedFilament?(): Promise<void>;
  /** Runs a `gcode_macro` the printer lists by its bare name, with no parameters. */
  runMacro?(name: string): Promise<void>;
  /** The fans a person may set, with their speed, asked of the printer now. */
  fans?(): Promise<PrinterFan[]>;
  /** Sets a fan of `fans()` to a speed in whole per cent, without waiting. */
  setFanSpeed?(fan: string, speedPct: number): Promise<void>;
  /** Every `gcode_macro` the printer lists, asked of the printer now. */
  macros?(): Promise<PrinterMacro[]>;
  /** Where the toolhead is and what a save would write, asked of the printer now. */
  controlReadings?(): Promise<ControlReadings>;
  /**
   * What the printer offered for control when Klipper was last ready: its levelling command (null
   * without one), how many tools it has, and the fans Klipper runs by itself (`heater_fan hotend`),
   * which a person does not set.
   */
  controlObjects?(): { levelling: LevelCommand | null; tools: number; autoFans: string[] };
  /**
   * Halts the printer at once and leaves it shut down until someone restarts its firmware, through
   * the write guard. Rejects when the printer cannot be asked or did not take it. Optional, like
   * `gcodeDirectory`.
   */
  emergencyStop?(): Promise<void>;
  /**
   * Restarts a Klipper in `shutdown` or `error`, through the write guard: `klipper` reloads the
   * host's program and configuration, `firmware` also resets the printer's boards. With `interrupt`
   * a firmware restart also goes to a Klipper that is `ready` or in `startup`, and ends whatever it
   * does. With `free`, asked for once the printer is free (F208), either kind also goes to a `ready`
   * Klipper with no print running or paused. Rejects when the printer cannot be asked or did not take
   * it. Optional, like `gcodeDirectory`.
   */
  restart?(
    kind: KlipperRestartKind,
    options?: { interrupt?: boolean; free?: boolean },
  ): Promise<void>;
  /** The heaters the printer listed with their `max_temp`, by the id of their readings. */
  heaterLimits?(): Array<{ id: string; maxTempC: number }>;
  /**
   * How many seconds after a start of the printer's firmware the last of the G-code runs that its
   * config schedules for then; 0 when it schedules none, null when the config is not known.
   */
  startupGcodeS?(): number | null;
  /**
   * Starts the print of a path the manager recorded on this printer. Rejects with `StartRefused` when
   * the printer definitely did not start, `StartUnclear` when it may have. Optional, like
   * `gcodeDirectory`.
   */
  startPrint?(path: string, recordedPaths: ReadonlySet<string>): Promise<void>;
  /**
   * The newest job in the printer's history; null without a job or a history. Asked and never
   * changed. Optional, like `gcodeDirectory`.
   */
  lastJob?(): Promise<{ jobId: string; filename: string } | null>;
  /**
   * Every job that began after `since`, oldest first, with the end each has so far; null when
   * the printer keeps no job history. Asked and never changed. A failed request rejects, so a
   * printer that is slow is not taken for one without history. Optional, like `lastJob`.
   */
  jobsSince?(since: Date): Promise<HistoryJob[] | null>;
  /**
   * What the printer's Klipper says about the farm's config file (F213 design 3.4): its switch
   * sensors as configured, the file's version and live values it loaded, whether `printer.cfg`
   * includes the file, and the file itself. Klipper only; rejects when the printer does not answer.
   */
  farmConfigFacts?(): Promise<FarmConfigFacts>;
  /** Writes `plastic-barrel.cfg` into the printer's config folder; nothing else is ever written there. */
  writeFarmConfig?(text: string): Promise<void>;
  /** Sets a number on a variable of the farm's own macro, without a restart (design 3.5). */
  setFarmVariable?(variable: LiveVariable): Promise<void>;
  uploadGcode?(input: {
    path: CheckedUploadPath;
    open: () => AsyncIterable<Uint8Array>;
    sizeBytes: number;
    sha256: string;
    signal?: AbortSignal;
    /** Told the bytes sent so far as the body streams. */
    onProgress?: (sentBytes: number) => void;
  }): Promise<GcodeEntry>;
}

export function emptySnapshot(connection: ConnectionState = 'connecting'): PrinterSnapshot {
  return {
    connection,
    klippy: null,
    stateMessage: null,
    displayMessage: null,
    job: {
      state: 'standby',
      filename: null,
      progress: null,
      printDurationS: null,
      estimatedTotalS: null,
      pauseCause: null,
      message: null,
      excludedObjects: null,
    },
    heaters: [],
    sensors: [],
    filamentSensors: [],
    steppersEnabled: null,
    axisLimits: null,
    activeTool: null,
    health: { host: null, drivers: [], softwareWarnings: [] },
  };
}
