import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type AxisLimits,
  babystepRefusal,
  type Clock,
  type ConsoleCommandHelp,
  type ConsoleLine,
  type ControlAction,
  type ControlActor,
  type ControlRefusal,
  controlRefusal,
  controlState,
  emergencyStopRefusal,
  type FarmRuntime,
  FEED_MM,
  type ForceMoveOffer,
  isBuiltInCommand,
  isConsoleQuestion,
  isEmergencyStop,
  isMoveStep,
  isPrintAction,
  type LevelCommand,
  type MacroBinding,
  type MaintenanceAction,
  type MaintenanceObjects,
  type MoveAxis,
  macroCandidates,
  offeredMacros,
  type PrinterAdapter,
  type PrinterFan,
  type PrinterLogEvent,
  type PrinterView,
  type PrintObjects,
  type ResolvedBinding,
  resolveBinding,
  type Scheduler,
  type ScrewResult,
  type ScrewState,
  type ScrewsTiltConfig,
  type SpoolPut,
  type SpoolUnlinked,
  screwsVerdict,
} from '@plastic-barrel/core';
import type { HeaterVia } from '@plastic-barrel/db';
import type { HeaterActor, HeaterWrites } from './heat-watch.ts';
import {
  type LockHolder,
  type PrinterLock,
  StartConflict,
  type StartConflictCode,
  untilHalted,
} from './print-start.ts';

/** Why a control action did not go: the codes of `ControlRefusal` and a few of the API's own. */
export type ControlRefusalCode =
  | ControlRefusal
  | 'already_shut_down'
  | Extract<StartConflictCode, 'action_in_progress' | 'action_waiting' | 'stop_in_progress'>
  | 'printer_not_found'
  | 'not_supported'
  | 'unknown_heater'
  | 'not_a_step'
  | 'too_far'
  | 'force_move_off'
  | 'no_binding'
  | 'macro_missing'
  | 'macro_not_allowed'
  | 'temperature_needed'
  | 'unknown_tool'
  | 'nothing_to_save'
  | 'unknown_fan'
  | 'no_result'
  | 'unknown_object'
  | 'last_object'
  | 'filament_change_open'
  | Exclude<SpoolPut, { ok: true }>['reason']
  | Exclude<SpoolUnlinked, { ok: true }>['reason']
  | 'no_filament_change'
  | 'change_moved_on'
  | 'spool_not_found'
  | 'spool_not_recorded';

/** The action is refused now; nothing reached the printer. */
export class ControlRefused extends Error {
  readonly code: ControlRefusalCode;
  constructor(code: ControlRefusalCode, message: string = code) {
    super(message);
    this.name = 'ControlRefused';
    this.code = code;
  }
}

/** The printer refused the command, or did not answer; the message is its answer. */
export class ControlFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ControlFailed';
  }
}

/** The log entries the actions write (spec 9.2), by action. */
const LOGGED: Partial<Record<ControlAction, PrinterLogEvent>> = {
  pause: 'print_paused',
  resume: 'print_resumed',
  cancel: 'print_cancelled',
  exclude_object: 'object_excluded',
  home: 'homed',
  move: 'moved',
  force_move: 'force_moved',
  motors_off: 'motors_off',
  babystep: 'babystep',
  load_filament: 'filament_loaded',
  unload_filament: 'filament_unloaded',
  level: 'levelled',
  bed_mesh: 'bed_mesh',
  screws_tilt: 'screws_measured',
  cold_pull: 'cold_pull',
  save_config: 'config_saved',
  macro: 'macro',
  set_fan: 'fan_set',
  console: 'console',
};

/** The maintenance actions, in the order `GET …/control` lists their bindings. */
const MAINTENANCE_ACTIONS: readonly MaintenanceAction[] = [
  'load_filament',
  'unload_filament',
  'level',
  'bed_mesh',
  'screws_tilt',
  'cold_pull',
];

/** Probe touches closer than this, in mm, are over the same screw. */
const SAME_SCREW_MM = 1;

/** A screw measurement's bed temperature as its log line ends: `bed 60 °C`, `bed not heated`. */
function bedText(bedC: number): string {
  return bedC > 0 ? `bed ${bedC} °C` : 'bed not heated';
}

/** The bed temperature a `screws_measured` line names; null when it names none. */
function bedOf(message: string | null): number | null {
  if (message === null) return null;
  if (message.endsWith('bed not heated')) return 0;
  const match = /bed (\d+(?:\.\d+)?) °C$/.exec(message);
  return match === null ? null : Number(match[1]);
}

function sameResults(a: readonly ScrewResult[], b: readonly ScrewResult[]): boolean {
  return (
    a.length === b.length &&
    a.every((result, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        other.id === result.id &&
        other.z === result.z &&
        other.sign === result.sign &&
        other.adjust === result.adjust
      );
    })
  );
}

/**
 * How long a pause or a cancel waits for Klipper before it answers that it waits: Klipper runs them
 * only after the command in progress, such as a bed mesh, which may take minutes (F188).
 */
const ANSWER_MS = 5_000;

/** What a pause or a cancel answers: done, or still waiting for Klipper and going later. */
export type QueuedAnswer = 'done' | 'waiting';

/** How many lines the console opens with. */
export const CONSOLE_LINES = 500;
/** How many lines it first asks for when it already shows some; more only when these fall short. */
const CONSOLE_NEW_LINES = 50;

/** What `GET …/console` answers. */
export interface ConsoleOverview {
  /** The lines after the one asked from, oldest first. */
  lines: ConsoleLine[];
  /** Whether `lines` replace what the reader has: the line asked from is gone, or none was named. */
  reset: boolean;
  /** Whether the printer's Moonraker answered; without it `lines` is empty and `reset` false. */
  online: boolean;
  /** `offline` while there is no Klipper to send a command to, else null. */
  refusal: ControlRefusalCode | null;
}

/** Why an action stopped waiting for Klipper, by the halt's reason. */
const HALTED: Record<string, string> = {
  emergency_stop: 'The emergency stop took the printer before Klipper answered',
  firmware_restart: 'A firmware restart took the printer before Klipper answered',
  klipper_restart: 'A Klipper restart took the printer before Klipper answered',
  'the manager stopped': 'The server stopped before Klipper answered',
};

function haltedFailure(reason: unknown): ControlFailed {
  const key = reason instanceof Error ? reason.message : String(reason);
  return new ControlFailed(
    HALTED[key] ?? 'Another command took the printer before Klipper answered',
  );
}

/** Repeated moves and babysteps by one person within this time extend one entry (spec 9.3). */
const MERGE_MS = 60_000;
/** A nozzle counts as heated once it is this close to its target. */
const HEAT_TOLERANCE_C = 3;
/** How long the farm waits for a nozzle to heat before it gives up. */
const HEAT_LIMIT_MS = 10 * 60_000;
/** How far back a resume looks for a nozzle switched off when the pause's start is unknown. */
const PAUSE_LOOKBACK_MS = 24 * 60 * 60_000;
/** How often a wait for heat looks at the printer. */
const HEAT_POLL_MS = 1000;

/** The temperature a maintenance action works at, with the tool it works on. */
export interface MaintenanceInput {
  /** The tool, from 0; the active tool when left out. */
  tool?: number;
  /** The nozzle temperature, in °C; the spool's temperature when left out (spec 4.2). */
  tempC?: number;
  /**
   * The bed temperature a screw measurement heats to first, in °C; 0 measures the bed as it is, and
   * the spool's bed temperature applies when left out (bed screws 3.1).
   */
  bedC?: number;
}

/** Where a screw measurement stands (bed screws 3.4). */
export interface ScrewsRun {
  stage: 'heating' | 'homing' | 'measuring';
  /** The bed temperature it heats to, in °C; 0 when it does not heat. */
  bedC: number;
  /** The screw the probe is at, from 1, while it measures; null before. */
  screw: number | null;
  /** How many screws the printer measures; 0 when its config does not say. */
  of: number;
}

/** The bed screws of a printer as `GET …/control` shows them (bed screws 8.3). */
export interface ScrewsTiltOverview {
  screws: ScrewsTiltConfig['screws'];
  thread: ScrewsTiltConfig['thread'];
  /** The bed's limits from the printer's X and Y axes, in mm; null when unknown. */
  bed: { minX: number; minY: number; maxX: number; maxY: number } | null;
  toleranceMm: number;
  run: ScrewsRun | null;
  /**
   * The last measurement Klipper holds, judged against the tolerance, with the time and the bed
   * temperature of the last `screws_measured` entry (null when the farm did not log it); null while
   * Klipper holds none.
   */
  last: {
    at: string | null;
    bedC: number | null;
    out: number;
    of: number;
    screws: Array<ScrewResult & { state: ScrewState; diffMm: number }>;
  } | null;
}

/** What `GET …/control` answers: what the printer takes now and what it offers. */
export interface ControlOverview {
  actions: Record<ControlAction, ControlRefusalCode | null>;
  bindings: Record<MaintenanceAction, ResolvedBinding | null>;
  /** The nozzle temperature of the last print on each tool, by tool number; empty when unknown. */
  spoolTempsC: Record<number, number>;
  /** The bed temperature of the last print, in °C; null when unknown. */
  spoolBedC: number | null;
  /** The Z offset the printer runs with that is not saved to its config, in mm; 0 when none. */
  unsavedZOffsetMm: number;
  /** Whether Klipper holds a configuration change that saving would write. */
  savePending: boolean;
  /** How many tools the printer has. */
  tools: number;
  /** The fans a person may set, with their speed now; empty while the printer cannot be asked. */
  fans: PrinterFan[];
  /** The fans Klipper runs by itself, by their object names; a person does not set them. */
  autoFans: string[];
  /** Where the toolhead is, in mm; null until every axis is homed or while the printer cannot be asked. */
  position: { X: number; Y: number; Z: number } | null;
  /** The axes Klipper has homed, such as `xyz`; empty when none or unknown. */
  homedAxes: string;
  /** Whether `FORCE_MOVE` works; null while the printer cannot be asked and on a round bed. */
  forceMove: ForceMoveOffer | null;
  /** The config sections a save would write, such as `bed_mesh default`. */
  saveSections: string[];
  /** The temperatures of a guided cold pull (spec 6.5). */
  coldPull: { hotC: number; coldC: number };
  /** The bed screws; null on a printer that has none and no macro bound to measure them. */
  screwsTilt: ScrewsTiltOverview | null;
}

/** What a printer's settings say about control, resolved on its catalogue scale. */
export interface ControlSettings {
  bindings: Record<MaintenanceAction, MacroBinding | null>;
  allowedMacros: readonly string[];
  coldPullHotC: number;
  coldPullColdC: number;
  screwsToleranceMm: number;
}

export interface PrinterControlDeps {
  farm: FarmRuntime;
  /** The printer's lock, shared with print starts. */
  printStarts: {
    withLock<T>(
      printerId: string,
      work: (lock: PrinterLock) => Promise<T>,
      holder?: LockHolder,
    ): Promise<T>;
    holds(printerId: string): boolean;
    conflict(printerId: string): StartConflict | null;
    /** Halts the printer past its lock and Klipper's queue. */
    emergencyStop(printerId: string, by: string | null): Promise<void>;
  };
  printerLog: {
    addEvent(
      printerId: string,
      event: {
        condition: PrinterLogEvent;
        subject: string | null;
        message?: string | null;
        value?: number | null;
        by?: { userId: string | null; via: ControlActor['via'] } | null;
        failed?: boolean;
      },
      at: Date,
    ): Promise<string>;
    recentByPerson(
      printerId: string,
      condition: PrinterLogEvent,
      userId: string,
      since: Date,
    ): Promise<{ id: string; message: string | null; value: number | null } | null>;
    extendEvent(
      id: string,
      changes: { message: string | null; value: number | null },
      clearedAt: Date,
    ): Promise<void>;
    list(
      printerId: string,
      options: { limit: number; condition?: PrinterLogEvent; failed?: boolean },
    ): Promise<Array<{ raisedAt: Date; message: string | null }>>;
  };
  /** Records a person's heater targets in `heater_actions` (spec 4.4). */
  heat: HeaterWrites | null;
  /**
   * The targets a person set to 0 on the printer's nozzles since `since`, each with the target
   * the nozzle had before (spec 4.6).
   */
  nozzlesSwitchedOff(
    printerId: string,
    since: Date,
  ): Promise<Array<{ heater: string; foundC: number }>>;
  /** The nozzle temperature of the last print on each tool of the printer, by tool number. */
  spoolTemps(printerId: string): Promise<Record<number, number>>;
  /** The bed temperature of the printer's last print, in °C; null when unknown. */
  spoolBedTemp(printerId: string): Promise<number | null>;
  settings(printerId: string): ControlSettings | null;
  clock: Clock;
  schedule: Scheduler;
  onHookError: (error: unknown, tap: string) => void;
}

/** The refusal a holder of the printer's lock gives another action. */
function lockRefusal(conflict: StartConflict): ControlRefusalCode {
  const { code } = conflict;
  return code === 'action_in_progress' || code === 'action_waiting' || code === 'stop_in_progress'
    ? code
    : 'start_in_progress';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A signed number as a log line shows it: `+10`, `-0.05`. */
function signed(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return `${rounded >= 0 ? '+' : ''}${rounded}`;
}

/** The moves a log entry holds, by axis: `X +10 Z -1` is X 10 and Z -1. */
function movesOf(message: string | null): Map<string, number> {
  const moves = new Map<string, number>();
  for (const [, axis = '', value = ''] of (message ?? '').matchAll(/([XYZ]) ([+-][\d.]+)/g)) {
    moves.set(axis, (moves.get(axis) ?? 0) + Number(value));
  }
  return moves;
}

/** The fan speeds a log entry holds: `fan 40%, fan_generic exhaust 100%`. */
function speedsOf(message: string | null): Map<string, number> {
  const speeds = new Map<string, number>();
  for (const [, id = '', pct = ''] of (message ?? '').matchAll(/(fan_generic \S+|fan) (\d+)%/g)) {
    speeds.set(id, Number(pct));
  }
  return speeds;
}

function movesText(moves: Map<string, number>): string {
  return ['X', 'Y', 'Z']
    .filter((axis) => moves.has(axis))
    .map((axis) => `${axis} ${signed(moves.get(axis) ?? 0)}`)
    .join(' ');
}

function heaterVia(actor: ControlActor): HeaterVia {
  return actor.via === 'bot' ? 'bot' : 'web';
}

/** The Klipper heater of a tool: `extruder` for tool 0, `extruder<n>` for the others. */
export function toolHeater(tool: number): string {
  return tool === 0 ? 'extruder' : `extruder${tool}`;
}

/**
 * Printer control and maintenance from the farm (printer control spec): every action takes the
 * printer's lock, is refused by the rules of `controlRefusal`, takes an auto printer with no job from
 * the scheduler before the command goes, and writes the printer log with the person and the channel,
 * failures included.
 */
export class PrinterControl {
  readonly #deps: PrinterControlDeps;
  /** The lock of the action whose work runs, so every command it sends checks for a halt. */
  readonly #lock = new AsyncLocalStorage<PrinterLock>();
  /** The screw measurements under way, by printer, with where the probe touched so far. */
  readonly #screwRuns = new Map<
    string,
    {
      stage: ScrewsRun['stage'];
      bedC: number;
      of: number;
      touches: Array<{ x: number; y: number }>;
    }
  >();

  constructor(deps: PrinterControlDeps) {
    this.#deps = deps;
  }

  /** What the printer takes now and what it offers for maintenance. */
  async overview(printerId: string): Promise<ControlOverview> {
    const view = this.#view(printerId);
    const adapter = this.#deps.farm.adapter(printerId);
    const settings = this.#deps.settings(printerId);
    const conflict = this.#deps.printStarts.conflict(printerId);
    const state = controlState({ ...this.#controlView(view), startInProgress: conflict !== null });
    const actions = Object.fromEntries(
      Object.entries(state).map(([action, refusal]) => [
        action,
        refusal === 'start_in_progress' && conflict !== null ? lockRefusal(conflict) : refusal,
      ]),
    ) as Record<ControlAction, ControlRefusalCode | null>;
    const objects = await this.#objects(view, adapter);
    const bindings = Object.fromEntries(
      MAINTENANCE_ACTIONS.map((action) => [
        action,
        resolveBinding(action, settings?.bindings[action] ?? null, objects),
      ]),
    ) as Record<MaintenanceAction, ResolvedBinding | null>;
    const online = view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
    const [unsavedZOffsetMm, savePending, spoolTempsC, spoolBedC, fans, readings, screwsTilt] =
      await Promise.all([
        online ? adapter?.zOffset?.().catch(() => 0) : 0,
        online ? adapter?.savePending?.().catch(() => false) : false,
        this.#deps.spoolTemps(printerId).catch((): Record<number, number> => ({})),
        this.#deps.spoolBedTemp(printerId).catch(() => null),
        online ? adapter?.fans?.().catch((): PrinterFan[] => []) : [],
        online ? adapter?.controlReadings?.().catch(() => undefined) : undefined,
        bindings.screws_tilt === null
          ? null
          : this.#screwsOverview(printerId, view, adapter, online, settings),
      ]);
    if (actions.save_config === null && !savePending && (unsavedZOffsetMm ?? 0) === 0) {
      actions.save_config = 'nothing_to_save';
    }
    return {
      actions,
      bindings,
      spoolTempsC,
      spoolBedC,
      unsavedZOffsetMm: unsavedZOffsetMm ?? 0,
      savePending: savePending ?? false,
      tools: adapter?.controlObjects?.().tools ?? 0,
      fans: fans ?? [],
      autoFans: adapter?.controlObjects?.().autoFans ?? [],
      position: readings?.position ?? null,
      homedAxes: readings?.homedAxes ?? '',
      forceMove: online ? (adapter?.forceMoveOffer?.() ?? null) : null,
      saveSections: readings?.saveSections ?? [],
      coldPull: { hotC: settings?.coldPullHotC ?? 250, coldC: settings?.coldPullColdC ?? 90 },
      screwsTilt,
    };
  }

  /**
   * Notes a probe's touch on a printer's console (bed screws 1.4): while the printer measures its
   * screws, each new place counts one more screw measured.
   */
  probed(printerId: string, x: number, y: number): void {
    const run = this.#screwRuns.get(printerId);
    if (run?.stage !== 'measuring') return;
    const known = run.touches.some(
      (touch) => Math.abs(touch.x - x) < SAME_SCREW_MM && Math.abs(touch.y - y) < SAME_SCREW_MM,
    );
    if (!known) run.touches.push({ x, y });
  }

  async #screwsOverview(
    printerId: string,
    view: PrinterView,
    adapter: PrinterAdapter | null,
    online: boolean,
    settings: ControlSettings | null,
  ): Promise<ScrewsTiltOverview> {
    const config = adapter?.screwsTiltConfig?.() ?? null;
    const toleranceMm = settings?.screwsToleranceMm ?? 0.05;
    const bed = view.snapshot.axisLimits;
    const going = this.#screwRuns.get(printerId);
    const run: ScrewsRun | null =
      going === undefined
        ? null
        : {
            stage: going.stage,
            bedC: going.bedC,
            screw:
              going.stage === 'measuring'
                ? Math.min(
                    going.touches.length + 1,
                    going.of > 0 ? going.of : Number.POSITIVE_INFINITY,
                  )
                : null,
            of: going.of,
          };
    const results = online
      ? ((await adapter?.screwsTiltResults?.().catch((): ScrewResult[] => [])) ?? [])
      : [];
    let last: ScrewsTiltOverview['last'] = null;
    if (results.length > 0) {
      const [entry] = await this.#deps.printerLog
        .list(printerId, { limit: 1, condition: 'screws_measured', failed: false })
        .catch(() => []);
      const verdict = screwsVerdict(
        results,
        toleranceMm,
        config?.screws ?? [],
        bed ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      );
      last = {
        at: entry?.raisedAt.toISOString() ?? null,
        bedC: bedOf(entry?.message ?? null),
        out: verdict.out,
        of: verdict.of,
        screws: results.map((result, index) => ({
          ...result,
          state: verdict.screws[index]?.state ?? 'level',
          diffMm: verdict.screws[index]?.diffMm ?? 0,
        })),
      };
    }
    return {
      screws: config?.screws ?? [],
      thread: config?.thread ?? 'CW-M3',
      bed,
      toleranceMm,
      run,
      last,
    };
  }

  /** The allowed macros the printer offers (spec 7), each marked when the printer lacks it. */
  async macros(printerId: string): Promise<ReturnType<typeof offeredMacros>> {
    this.#view(printerId);
    // A printer that cannot be asked shows every allowed macro as missing.
    const listed =
      (await this.#deps.farm
        .adapter(printerId)
        ?.macros?.()
        .catch(() => [])) ?? [];
    return offeredMacros(this.#deps.settings(printerId)?.allowedMacros ?? [], listed);
  }

  /** Every macro a person may put on the allow-list, with its description. */
  async macroCandidates(printerId: string): Promise<ReturnType<typeof macroCandidates>> {
    this.#view(printerId);
    return macroCandidates((await this.#deps.farm.adapter(printerId)?.macros?.()) ?? []);
  }

  /**
   * The objects of the print on the bed, the ones skipped and the one printing now, with the bed's
   * limits to draw them on. Refused `not_supported` on a printer without `[exclude_object]`.
   */
  async printObjects(printerId: string): Promise<PrintObjects & { bed: AxisLimits | null }> {
    const view = this.#view(printerId);
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter === null) throw new ControlRefused('printer_not_found');
    const { connection, klippy } = view.snapshot;
    if (connection !== 'online' || klippy === null || klippy === 'disconnected') {
      throw new ControlRefused('offline');
    }
    if (klippy !== 'ready') throw new ControlRefused('not_ready');
    const objects = await this.#need(adapter.printObjects?.bind(adapter))().catch(
      (error: unknown) => {
        if (error instanceof ControlRefused) throw error;
        throw new ControlFailed(messageOf(error));
      },
    );
    if (objects === null) throw new ControlRefused('not_supported');
    return { bed: view.snapshot.axisLimits ?? null, ...objects };
  }

  /**
   * Skips an object of the print for the rest of it (Klipper's `EXCLUDE_OBJECT`), by its name in any
   * case. An object already skipped is done and sends nothing; an object the print does not define
   * is refused `unknown_object`, and the last object still printing `last_object`: a print with
   * nothing left would only move, and cancelling says what is meant.
   */
  excludeObject(printerId: string, name: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'exclude_object', actor, async (adapter) => {
      const objects = await this.#need(adapter.printObjects?.bind(adapter))();
      if (objects === null) throw new ControlRefused('not_supported');
      const wanted = name.toUpperCase();
      const object = objects.objects.find((candidate) => candidate.name.toUpperCase() === wanted);
      if (object === undefined) throw new ControlRefused('unknown_object', `No object ${name}`);
      const skipped = new Set(objects.excluded.map((excluded) => excluded.toUpperCase()));
      if (skipped.has(wanted)) return;
      const left = objects.objects.filter(
        (candidate) => !skipped.has(candidate.name.toUpperCase()),
      );
      if (left.length <= 1) {
        throw new ControlRefused('last_object', `${object.name} is the last object of the print`);
      }
      await this.#send(printerId, 'exclude_object', actor, object.name, () =>
        this.#need(adapter.excludeObject?.bind(adapter))(object.name),
      );
    });
  }

  /**
   * Pauses the print. Klipper pauses only after the command it runs, so after a few seconds without
   * its answer this resolves `waiting`: the pause still goes when Klipper is free, and the printer's
   * view shows it waiting (F188).
   */
  pause(printerId: string, actor: ControlActor): Promise<QueuedAnswer> {
    return this.#queued(printerId, 'pause', actor, (adapter) => adapter.pausePrint?.bind(adapter));
  }

  /**
   * Resumes a paused print, whatever paused it. A nozzle a person switched off during the pause
   * heats back to the target it had first, and the resume waits for it (spec 4.6).
   */
  resume(printerId: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'resume', actor, async (adapter, view) => {
      const since =
        view.waitingSince ?? new Date(this.#deps.clock.now().getTime() - PAUSE_LOOKBACK_MS);
      const off = await this.#deps.nozzlesSwitchedOff(printerId, since);
      await this.#send(printerId, 'resume', actor, null, async () => {
        for (const { heater, foundC } of off) {
          const now = this.#view(printerId).snapshot.heaters.find(
            (reading) => reading.id === heater,
          );
          // A nozzle someone heated again since keeps the target they gave it.
          if (foundC <= 0 || (now?.target ?? 0) > 0) continue;
          await this.#setTarget(printerId, adapter, heater, foundC, actor);
          await this.#waitForHeat(printerId, heater, foundC);
        }
        await this.#need(adapter.resumePrint?.bind(adapter))();
      });
    });
  }

  /** Cancels the print; like `pause`, it answers `waiting` while Klipper runs another command. */
  cancelPrint(printerId: string, actor: ControlActor): Promise<QueuedAnswer> {
    return this.#queued(printerId, 'cancel', actor, (adapter) =>
      adapter.cancelPrint?.bind(adapter),
    );
  }

  /**
   * Sends a pause or a cancel, which Klipper queues behind the command it runs. Resolves `done` once
   * Klipper answered, or `waiting` when it has not within `ANSWER_MS`: the action then keeps the
   * printer and goes on in the background, says so in the printer's view, and ends when Klipper
   * answers, gives up, or an emergency stop or a restart takes the printer. A failure after the
   * answer is in the printer log only.
   */
  #queued(
    printerId: string,
    action: 'pause' | 'cancel',
    actor: ControlActor,
    method: (adapter: PrinterAdapter) => (() => Promise<void>) | undefined,
  ): Promise<QueuedAnswer> {
    const { farm, schedule, clock } = this.#deps;
    return new Promise((resolve, reject) => {
      let answered = false;
      this.#act(printerId, action, actor, async (adapter, _view, lock) => {
        const command = this.#need(method(adapter));
        const sending = this.#send(printerId, action, actor, null, command);
        const since = clock.now();
        const cancelTimer = schedule.after(ANSWER_MS, () => {
          answered = true;
          lock.waiting();
          resolve('waiting');
          void farm.noteQueuedAction(printerId, { action, since });
        });
        try {
          await sending;
        } finally {
          cancelTimer();
          if (answered) await farm.noteQueuedAction(printerId, null);
        }
      }).then(
        () => {
          if (!answered) resolve('done');
        },
        (error: unknown) => {
          if (!answered) reject(error);
        },
      );
    });
  }

  /** Sets one heater's target, recorded in `heater_actions` (spec 4.4). */
  setHeater(
    printerId: string,
    heater: string,
    targetC: number,
    actor: ControlActor,
  ): Promise<void> {
    return this.#act(printerId, 'set_heater', actor, async (adapter, view) => {
      if (!view.snapshot.heaters.some((reading) => reading.id === heater)) {
        throw new ControlRefused('unknown_heater', `The printer has no heater ${heater}`);
      }
      try {
        await this.#setTarget(printerId, adapter, heater, targetC, actor);
      } catch (error) {
        throw new ControlFailed(messageOf(error));
      }
    });
  }

  /**
   * Sets a fan's speed in whole per cent: the part cooling fan or a `fan_generic` the printer lists
   * (`fans()`). Fans Klipper runs by itself are refused. Presses by one person within a minute
   * extend one log entry.
   */
  setFan(printerId: string, fan: string, speedPct: number, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'set_fan', actor, async (adapter) => {
      const fans = (await adapter.fans?.()) ?? [];
      if (!fans.some((candidate) => candidate.id === fan)) {
        throw new ControlRefused('unknown_fan', `The printer has no fan ${fan} to set`);
      }
      try {
        await this.#need(adapter.setFanSpeed?.bind(adapter))(fan, speedPct);
      } catch (error) {
        await this.#log(printerId, 'set_fan', actor, messageOf(error), null, true);
        throw new ControlFailed(messageOf(error));
      }
      await this.#merge(printerId, 'set_fan', actor, (previous) => {
        const speeds = speedsOf(previous?.message ?? null);
        speeds.set(fan, speedPct);
        return { message: [...speeds].map(([id, pct]) => `${id} ${pct}%`).join(', '), value: null };
      });
    });
  }

  /** Switches every heater off, a paused print's too (spec 4.3). */
  coolDown(printerId: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'cool_down', actor, async (adapter, view) => {
      try {
        await this.#need(adapter.heatersOff?.bind(adapter))();
      } catch (error) {
        throw new ControlFailed(messageOf(error));
      }
      const writes = view.snapshot.heaters.map(({ id }) => ({ heater: id, targetC: 0 }));
      await this.#recordHeat(view, writes, actor);
    });
  }

  home(printerId: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'home', actor, (adapter) =>
      this.#send(printerId, 'home', actor, null, () => this.#need(adapter.home?.bind(adapter))()),
    );
  }

  move(printerId: string, axis: MoveAxis, distanceMm: number, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'move', actor, async (adapter) => {
      const text = `${axis} ${signed(distanceMm)}`;
      try {
        await this.#need(adapter.move?.bind(adapter))(axis, distanceMm);
      } catch (error) {
        await this.#log(printerId, 'move', actor, messageOf(error), null, true);
        throw new ControlFailed(messageOf(error));
      }
      await this.#merge(printerId, 'move', actor, (previous) => {
        const moves = movesOf(previous?.message ?? null);
        moves.set(axis, (moves.get(axis) ?? 0) + distanceMm);
        return { message: previous === null ? text : movesText(moves), value: null };
      });
    });
  }

  /**
   * Moves an axis by Klipper's `FORCE_MOVE`, homed or not: nothing stops it at the end of its travel,
   * and Klipper does not notice that it moved. Without the command in the printer's config the answer
   * is `force_move_off`: Klipper itself would say "ok" and move nothing.
   */
  forceMove(
    printerId: string,
    axis: MoveAxis,
    distanceMm: number,
    actor: ControlActor,
  ): Promise<void> {
    return this.#act(printerId, 'force_move', actor, async (adapter) => {
      if (!isMoveStep(axis, distanceMm)) {
        throw new ControlRefused('not_a_step', `${signed(distanceMm)} mm is not a step on ${axis}`);
      }
      const offer = adapter.forceMoveOffer?.() ?? null;
      if (offer === null) throw new ControlRefused('not_supported');
      if (!offer.enabled) {
        throw new ControlRefused('force_move_off', 'enable_force_move is not set in [force_move]');
      }
      try {
        await this.#need(adapter.forceMove?.bind(adapter))(axis, distanceMm);
      } catch (error) {
        await this.#log(printerId, 'force_move', actor, messageOf(error), null, true);
        throw new ControlFailed(messageOf(error));
      }
      await this.#merge(printerId, 'force_move', actor, (previous) => {
        const moves = movesOf(previous?.message ?? null);
        moves.set(axis, (moves.get(axis) ?? 0) + distanceMm);
        return { message: movesText(moves), value: null };
      });
    });
  }

  /**
   * Motors off. A printer with no job also takes it from a person who may only switch stray heat
   * and motors off (`printers.operate`, spec 10.3): `takeFromScheduler` false leaves its mode.
   */
  motorsOff(printerId: string, actor: ControlActor, takeFromScheduler = true): Promise<void> {
    return this.#act(
      printerId,
      'motors_off',
      actor,
      (adapter) =>
        this.#send(printerId, 'motors_off', actor, null, () =>
          this.#need(adapter.motorsOff?.bind(adapter))(),
        ),
      takeFromScheduler,
    );
  }

  babystep(printerId: string, adjustMm: number, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'babystep', actor, async (adapter) => {
      const before = (await adapter.zOffset?.()) ?? 0;
      const refusal = babystepRefusal(before, adjustMm);
      if (refusal !== null) throw new ControlRefused(refusal);
      try {
        await this.#need(adapter.babystep?.bind(adapter))(adjustMm);
      } catch (error) {
        await this.#log(printerId, 'babystep', actor, messageOf(error), null, true);
        throw new ControlFailed(messageOf(error));
      }
      const after = Math.round((before + adjustMm) * 1000) / 1000;
      await this.#merge(printerId, 'babystep', actor, () => ({
        message: `${signed(after)} mm`,
        value: after,
      }));
    });
  }

  /**
   * Runs a maintenance action by its binding (spec 6): loading and unloading at the spool's
   * temperature, heating first when the binding takes no temperature (6.3); levelling and the bed
   * mesh home first (6.4); a cold pull runs its bound macro, and without one has nothing to run here
   * (its guided steps set heater targets).
   */
  maintain(
    printerId: string,
    action: MaintenanceAction,
    input: MaintenanceInput,
    actor: ControlActor,
  ): Promise<void> {
    return this.#act(printerId, action, actor, async (adapter, view) => {
      const settings = this.#deps.settings(printerId);
      const binding = resolveBinding(
        action,
        settings?.bindings[action] ?? null,
        await this.#objects(view, adapter),
      );
      if (binding === null) throw new ControlRefused('no_binding', `Nothing is bound to ${action}`);
      if (!binding.present) {
        throw new ControlRefused('macro_missing', `The printer has no ${binding.command}`);
      }
      if (action === 'screws_tilt') {
        return this.#measureScrews(printerId, adapter, view, binding, input, actor);
      }
      const tools = adapter.controlObjects?.().tools ?? 1;
      const tool = input.tool ?? view.snapshot.activeTool ?? 0;
      if (!(Number.isInteger(tool) && tool >= 0 && tool < Math.max(tools, 1))) {
        throw new ControlRefused('unknown_tool', `The printer has no tool ${tool}`);
      }
      const heats = action === 'load_filament' || action === 'unload_filament';
      let tempC: number | undefined;
      if (heats) {
        const temps: Record<number, number> = await this.#deps
          .spoolTemps(printerId)
          .catch(() => ({}));
        tempC = input.tempC ?? temps[tool];
        if (tempC === undefined) {
          throw new ControlRefused('temperature_needed', 'Say the nozzle temperature');
        }
      }
      const message = [binding.command, tempC === undefined ? null : `${tempC} °C`]
        .filter((part) => part !== null)
        .join(' ');
      await this.#send(printerId, action, actor, message, async () => {
        if (action === 'level' || action === 'bed_mesh')
          await this.#need(adapter.home?.bind(adapter))();
        if (heats && tempC !== undefined && binding.tempParam === null) {
          const heater = toolHeater(
            binding.toolParam === null ? (view.snapshot.activeTool ?? 0) : tool,
          );
          await this.#setTarget(printerId, adapter, heater, tempC, actor);
          await this.#waitForHeat(printerId, heater, tempC);
        }
        await this.#runBinding(adapter, binding, action, tempC, tool);
      });
    });
  }

  /**
   * What a filament change may work on now: the heads its macros can be told to take, only the active
   * one when either macro names no tool, and why it cannot start, null when it can.
   */
  async changeHeads(
    printerId: string,
  ): Promise<{ tools: number[]; refusal: ControlRefusalCode | null }> {
    const view = this.#view(printerId);
    const adapter = this.#deps.farm.adapter(printerId);
    const bound = this.#deps.settings(printerId)?.bindings;
    const objects = await this.#objects(view, adapter);
    const macros = (['unload_filament', 'load_filament'] as const).map((action) =>
      resolveBinding(action, bound?.[action] ?? null, objects),
    );
    const every = macros.every((macro) => (macro?.toolParam ?? null) !== null);
    const count = Math.max(adapter?.controlObjects?.().tools ?? 1, 1);
    const conflict = this.#deps.printStarts.conflict(printerId);
    const refusal =
      controlRefusal({ ...this.#controlView(view), startInProgress: false }, 'load_filament') ??
      (conflict === null ? null : lockRefusal(conflict)) ??
      (macros.includes(null) ? 'no_binding' : null) ??
      (macros.some((macro) => macro?.present === false) ? 'macro_missing' : null);
    return {
      tools: every ? [...Array(count).keys()] : [view.snapshot.activeTool ?? 0],
      refusal,
    };
  }

  /**
   * Feeds `FEED_MM` of filament through the active nozzle at `tempC`, heating it first (filament
   * change design): refused whenever loading is, and logged with it.
   */
  feedFilament(printerId: string, tempC: number, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'load_filament', actor, async (adapter, view) => {
      const heater = toolHeater(view.snapshot.activeTool ?? 0);
      const message = `${FEED_MM} mm, ${tempC} °C`;
      await this.#send(printerId, 'load_filament', actor, message, async () => {
        await this.#setTarget(printerId, adapter, heater, tempC, actor);
        await this.#waitForHeat(printerId, heater, tempC);
        await this.#need(adapter.feedFilament?.bind(adapter))();
      });
    });
  }

  /**
   * Measures the bed screws (bed screws section 3): heats the bed to `bedC` and waits for it unless
   * it is 0, homes every axis even on a homed printer, runs the binding and reads Klipper's result.
   * The bed stays hot for the next measurement. A binding that changed nothing answers `no_result`.
   */
  async #measureScrews(
    printerId: string,
    adapter: PrinterAdapter,
    view: PrinterView,
    binding: ResolvedBinding,
    input: MaintenanceInput,
    actor: ControlActor,
  ): Promise<void> {
    const bedC =
      input.bedC ?? (await this.#deps.spoolBedTemp(printerId).catch(() => null)) ?? undefined;
    if (bedC === undefined) {
      throw new ControlRefused('temperature_needed', 'Say the bed temperature');
    }
    const config = adapter.screwsTiltConfig?.() ?? null;
    const run = {
      stage: 'heating' as ScrewsRun['stage'],
      bedC,
      of: config?.screws.length ?? 0,
      touches: [] as Array<{ x: number; y: number }>,
    };
    this.#screwRuns.set(printerId, run);
    try {
      let before: ScrewResult[];
      let after: ScrewResult[];
      try {
        const results = this.#need(adapter.screwsTiltResults?.bind(adapter));
        before = await results();
        if (bedC > 0) {
          await this.#setTarget(printerId, adapter, 'heater_bed', bedC, actor);
          await this.#waitForHeat(printerId, 'heater_bed', bedC);
        }
        run.stage = 'homing';
        await this.#need(adapter.home?.bind(adapter))({ always: true });
        run.stage = 'measuring';
        if (isBuiltInCommand(binding)) {
          await this.#need(adapter.screwsTilt?.bind(adapter))();
        } else {
          await this.#need(adapter.runBoundMacro?.bind(adapter))({
            macro: binding.command,
            tempParam: null,
            toolParam: null,
          });
        }
        after = await results();
      } catch (error) {
        if (error instanceof ControlRefused) throw error;
        await this.#log(printerId, 'screws_tilt', actor, messageOf(error), null, true);
        throw new ControlFailed(messageOf(error));
      }
      if (after.length === 0 || sameResults(before, after)) {
        const message = `${binding.command} measured nothing`;
        await this.#log(printerId, 'screws_tilt', actor, message, null, true);
        throw new ControlRefused('no_result', message);
      }
      const verdict = screwsVerdict(
        after,
        this.#deps.settings(printerId)?.screwsToleranceMm ?? 0.05,
        config?.screws ?? [],
        view.snapshot.axisLimits ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      );
      await this.#log(
        printerId,
        'screws_tilt',
        actor,
        `${verdict.message}; ${bedText(bedC)}`,
        verdict.maxDiffMm,
        false,
      );
    } finally {
      this.#screwRuns.delete(printerId);
    }
  }

  /**
   * Applies a babystep offset and saves the config, which restarts Klipper (spec 6.6). Refused when
   * there is nothing to save.
   */
  saveConfig(printerId: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'save_config', actor, async (adapter) => {
      const offset = (await adapter.zOffset?.()) ?? 0;
      const pending = (await adapter.savePending?.()) ?? false;
      if (offset === 0 && !pending) throw new ControlRefused('nothing_to_save');
      const probe = this.#deps.farm.view(printerId)?.capabilities.includes('bed_probe') ?? false;
      const message = offset === 0 ? null : `Z ${signed(offset)} mm`;
      await this.#send(printerId, 'save_config', actor, message, async () => {
        if (offset !== 0)
          await this.#need(adapter.applyZOffset?.bind(adapter))(probe ? 'probe' : 'endstop');
        await this.#need(adapter.saveConfig?.bind(adapter))();
      });
    });
  }

  /** Runs a macro of the allow-list by its bare name (spec 7.3). */
  runMacro(printerId: string, name: string, actor: ControlActor): Promise<void> {
    return this.#act(printerId, 'macro', actor, async (adapter) => {
      const offered = offeredMacros(
        this.#deps.settings(printerId)?.allowedMacros ?? [],
        (await adapter.macros?.()) ?? [],
      );
      const macro = offered.find((entry) => entry.name.toUpperCase() === name.toUpperCase());
      if (macro === undefined) throw new ControlRefused('macro_not_allowed');
      if (!macro.present) throw new ControlRefused('macro_missing');
      await this.#send(printerId, 'macro', actor, macro.name, () =>
        this.#need(adapter.runMacro?.bind(adapter))(macro.name),
      );
    });
  }

  /**
   * What the printer's console says after the line of `since`, or its last lines when none is named
   * or Moonraker no longer has it (console design, rule 2).
   */
  async console(printerId: string, since: number | null): Promise<ConsoleOverview> {
    const view = this.#view(printerId);
    const refusal = this.#consoleRefusal(view);
    const adapter = this.#deps.farm.adapter(printerId);
    const read = async (count: number) => (await adapter?.consoleLines?.(count)) ?? [];
    try {
      if (since !== null) {
        for (const count of [CONSOLE_NEW_LINES, CONSOLE_LINES]) {
          const lines = await read(count);
          const last = lines.findLastIndex((line) => line.time === since);
          if (last >= 0) {
            return { lines: lines.slice(last + 1), reset: false, online: true, refusal };
          }
        }
      }
      return { lines: await read(CONSOLE_LINES), reset: true, online: true, refusal };
    } catch {
      return { lines: [], reset: false, online: false, refusal };
    }
  }

  #consoleRefusal(view: PrinterView): ControlRefusal | null {
    return controlRefusal({ ...this.#controlView(view), startInProgress: false }, 'console');
  }

  /** The commands the printer describes, macros included. */
  async consoleCommands(printerId: string): Promise<ConsoleCommandHelp[]> {
    this.#view(printerId);
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter === null) throw new ControlRefused('printer_not_found');
    try {
      return await this.#need(adapter.consoleCommands?.bind(adapter))();
    } catch (error) {
      if (error instanceof ControlRefused) throw error;
      throw new ControlFailed(messageOf(error));
    }
  }

  /**
   * Sends what a person typed at the console, one line or several, as the printer's own interface
   * would (ADR 0025): nothing is checked, and it neither takes the printer's lock nor waits for it.
   * Resolves `done` once Klipper ran it, or `running` when it has not within `ANSWER_MS`; a failure
   * after that is on the console and in the printer log. `M112` on any line goes as the emergency
   * stop. An idle auto printer turns manual first, unless the text only asks something.
   */
  async sendConsole(
    printerId: string,
    input: string,
    actor: ControlActor,
  ): Promise<'done' | 'running'> {
    const script = input.trim();
    const before = this.#view(printerId);
    if (isEmergencyStop(script)) {
      const refusal = emergencyStopRefusal(before.snapshot);
      if (refusal !== null) throw new ControlRefused(refusal);
      try {
        await this.#deps.printStarts.emergencyStop(printerId, actor.name);
      } catch (error) {
        throw new ControlFailed(messageOf(error));
      }
      return 'done';
    }
    const refusal = this.#consoleRefusal(before);
    if (refusal !== null) throw new ControlRefused(refusal);
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter === null) throw new ControlRefused('printer_not_found');
    const send = this.#need(adapter.sendConsole?.bind(adapter));
    const question = isConsoleQuestion(script);
    // A print start that holds the printer is a print: it keeps the mode, as a running one does.
    if (!question && this.#deps.printStarts.conflict(printerId) === null) {
      await this.#deps.farm.takeForControl(printerId, actor, 'console', this.#deps.clock.now());
    }
    const heatIsTheirs = !question && !this.#printHeats(printerId);
    return new Promise((resolve, reject) => {
      let logged: Promise<void> | null = null;
      const cancelTimer = this.#deps.schedule.after(ANSWER_MS, () => {
        // Now, so the log has the person even if the server stops before the command ends.
        logged = this.#log(printerId, 'console', actor, script, null, false);
        void logged.then(() => resolve('running'));
      });
      const run = async () => {
        try {
          await send(script);
        } catch (error) {
          const answer = messageOf(error);
          await this.#log(printerId, 'console', actor, `${script}: ${answer}`, null, true);
          throw new ControlFailed(answer);
        } finally {
          cancelTimer();
          if (heatIsTheirs && !this.#printHeats(printerId)) {
            await this.#recordChangedHeat(adapter, before, actor);
          }
        }
        await (logged ?? this.#log(printerId, 'console', actor, script, null, false));
      };
      run().then(() => resolve('done'), reject);
    });
  }

  /** Whether a print or its start may be what sets the heaters now. */
  #printHeats(printerId: string): boolean {
    return (
      this.#deps.printStarts.conflict(printerId) !== null ||
      this.#deps.farm.view(printerId)?.snapshot.job.state === 'printing'
    );
  }

  /**
   * Records the heater targets a console command changed as set by this person: the farm cannot tell
   * from a text what it heats, so it asks the printer afterwards.
   */
  async #recordChangedHeat(
    adapter: PrinterAdapter,
    before: PrinterView,
    actor: ControlActor,
  ): Promise<void> {
    // A Klipper that restarts or was stopped has no targets, and its heaters are off.
    const targets = (await adapter.heaterTargets?.().catch(() => null)) ?? {};
    const writes = before.snapshot.heaters.flatMap(({ id, target }) => {
      const targetC = targets[id];
      return targetC === undefined || targetC === target ? [] : [{ heater: id, targetC }];
    });
    if (writes.length > 0) await this.#recordHeat(before, writes, actor);
  }

  async #runBinding(
    adapter: PrinterAdapter,
    binding: ResolvedBinding,
    action: MaintenanceAction,
    tempC: number | undefined,
    tool: number,
  ): Promise<void> {
    if (isBuiltInCommand(binding)) {
      if (action === 'bed_mesh' && binding.command.toUpperCase() === 'BED_MESH_CALIBRATE') {
        return this.#need(adapter.bedMeshCalibrate?.bind(adapter))();
      }
      return this.#need(adapter.level?.bind(adapter))(
        binding.command.toUpperCase() as LevelCommand,
      );
    }
    await this.#need(adapter.runBoundMacro?.bind(adapter))({
      macro: binding.command,
      tempParam: binding.tempParam,
      ...(tempC === undefined ? {} : { tempC }),
      toolParam: binding.toolParam,
      tool,
    });
  }

  /**
   * The frame of every action: the printer exists and may be written to, its lock is free, the rules
   * allow the action, and an auto printer with no job is taken from the scheduler first.
   */
  async #act<T>(
    printerId: string,
    action: ControlAction,
    actor: ControlActor,
    work: (adapter: PrinterAdapter, view: PrinterView, lock: PrinterLock) => Promise<T>,
    takeFromScheduler = true,
  ): Promise<T> {
    this.#view(printerId);
    try {
      return await this.#deps.printStarts.withLock(
        printerId,
        async (lock) => {
          const view = this.#view(printerId);
          const refusal = controlRefusal(
            { ...this.#controlView(view), startInProgress: false },
            action,
          );
          if (refusal !== null) throw new ControlRefused(refusal);
          const adapter = this.#deps.farm.adapter(printerId);
          if (adapter === null) throw new ControlRefused('printer_not_found');
          if (takeFromScheduler && !isPrintAction(action)) {
            await this.#deps.farm.takeForControl(printerId, actor, action, this.#deps.clock.now());
          }
          // An emergency stop or a restart may take the printer while this waits for Klipper: the
          // action lets go at once, and sends nothing more.
          return await untilHalted(
            this.#lock.run(lock, () => work(adapter, view, lock)),
            lock.halt,
          ).catch((error: unknown) => {
            throw lock.halt.aborted ? haltedFailure(lock.halt.reason) : error;
          });
        },
        'action',
      );
    } catch (error) {
      if (error instanceof StartConflict) {
        throw new ControlRefused(lockRefusal(error), error.message);
      }
      throw error;
    }
  }

  /** Sends a command and logs it; a failure is logged with the printer's answer and rethrown. */
  async #send(
    printerId: string,
    action: ControlAction,
    actor: ControlActor,
    message: string | null,
    command: () => Promise<void>,
  ): Promise<void> {
    const halt = this.#lock.getStore()?.halt;
    try {
      await (halt === undefined ? command() : untilHalted(command(), halt));
    } catch (error) {
      if (error instanceof ControlRefused) throw error;
      const failure = halt?.aborted === true ? haltedFailure(halt.reason) : error;
      await this.#log(printerId, action, actor, messageOf(failure), null, true);
      throw new ControlFailed(messageOf(failure));
    }
    await this.#log(printerId, action, actor, message, null, false);
  }

  async #log(
    printerId: string,
    action: ControlAction,
    actor: ControlActor,
    message: string | null,
    value: number | null,
    failed: boolean,
  ): Promise<void> {
    const condition = LOGGED[action];
    if (condition === undefined) return;
    try {
      await this.#deps.printerLog.addEvent(
        printerId,
        {
          condition,
          subject: actor.name,
          message,
          value,
          by: { userId: actor.userId, via: actor.via },
          failed,
        },
        this.#deps.clock.now(),
      );
    } catch (error) {
      this.#deps.onHookError(error, 'printer-control');
    }
  }

  /** Extends the person's entry of the last minute, or writes a new one (spec 9.3). */
  async #merge(
    printerId: string,
    action: 'move' | 'force_move' | 'babystep' | 'set_fan',
    actor: ControlActor,
    next: (previous: { message: string | null; value: number | null } | null) => {
      message: string | null;
      value: number | null;
    },
  ): Promise<void> {
    const condition = LOGGED[action] as PrinterLogEvent;
    const now = this.#deps.clock.now();
    try {
      const previous =
        actor.userId === null
          ? null
          : await this.#deps.printerLog.recentByPerson(
              printerId,
              condition,
              actor.userId,
              new Date(now.getTime() - MERGE_MS),
            );
      const { message, value } = next(previous);
      if (previous !== null) {
        await this.#deps.printerLog.extendEvent(previous.id, { message, value }, now);
        return;
      }
      await this.#log(printerId, action, actor, message, value, false);
    } catch (error) {
      this.#deps.onHookError(error, 'printer-control');
    }
  }

  async #setTarget(
    printerId: string,
    adapter: PrinterAdapter,
    heater: string,
    targetC: number,
    actor: ControlActor,
  ): Promise<void> {
    const before = this.#view(printerId);
    await this.#need(adapter.setHeaterTarget?.bind(adapter))(heater, targetC);
    await this.#recordHeat(before, [{ heater, targetC }], actor);
  }

  async #recordHeat(
    before: PrinterView,
    writes: Array<{ heater: string; targetC: number }>,
    actor: ControlActor,
  ): Promise<void> {
    const by: HeaterActor = { userId: actor.userId, via: heaterVia(actor) };
    try {
      await this.#deps.heat?.wrote(before, writes, 'person', by);
    } catch (error) {
      this.#deps.onHookError(error, 'printer-control');
    }
  }

  /** Waits until the heater is within a few degrees of its target; gives up after ten minutes. */
  async #waitForHeat(printerId: string, heater: string, targetC: number): Promise<void> {
    const { schedule } = this.#deps;
    let waitedMs = 0;
    for (;;) {
      const view = this.#view(printerId);
      if (view.snapshot.klippy !== 'ready') throw new ControlFailed('Klipper is not ready');
      const reading = view.snapshot.heaters.find((candidate) => candidate.id === heater);
      if (reading !== undefined && reading.temperature >= targetC - HEAT_TOLERANCE_C) return;
      if (waitedMs >= HEAT_LIMIT_MS) {
        throw new ControlFailed(`${heater} did not reach ${targetC} °C in ten minutes`);
      }
      await new Promise<void>((resolve) => schedule.after(HEAT_POLL_MS, resolve));
      waitedMs += HEAT_POLL_MS;
    }
  }

  /** What the printer offers for maintenance, as its adapter read it. */
  async #objects(view: PrinterView, adapter: PrinterAdapter | null): Promise<MaintenanceObjects> {
    const macros =
      view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready'
        ? ((await adapter?.macros?.().catch(() => [])) ?? [])
        : [];
    return {
      macros: macros.map((macro) => macro.name),
      levelling: adapter?.controlObjects?.().levelling ?? null,
      bedMesh: view.capabilities.includes('bed_mesh'),
      screwsTilt: view.capabilities.includes('screws_tilt'),
    };
  }

  #controlView(view: PrinterView) {
    return { snapshot: view.snapshot, needsCheck: view.needsCheck };
  }

  #view(printerId: string): PrinterView {
    const view = this.#deps.farm.view(printerId);
    if (view === null) throw new ControlRefused('printer_not_found', 'No such printer');
    return view;
  }

  /** The adapter method, or a refusal when the printer's adapter does not offer it. */
  /** The adapter's command, which sends nothing once an emergency stop or a restart halted the action. */
  #need<A extends unknown[], R>(
    method: ((...args: A) => Promise<R>) | undefined,
  ): (...args: A) => Promise<R> {
    if (method === undefined) throw new ControlRefused('not_supported');
    const halt = this.#lock.getStore()?.halt;
    return (...args: A) =>
      halt?.aborted === true ? Promise.reject(haltedFailure(halt.reason)) : method(...args);
  }
}
