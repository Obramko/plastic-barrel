/** Klipper's own state as Moonraker reports it. */

import type { KlipperRestartKind } from './adapter.ts';
import type { PrinterView } from './hooks.ts';
import { FORGET_PREPARATION_S } from './printer-config/quirks.ts';
import type { RepairReason } from './printing/repair.ts';
export type KlippyState = 'ready' | 'startup' | 'shutdown' | 'error' | 'disconnected';

/** Whether the manager can talk to the printer's API at all. */
export type ConnectionState = 'connecting' | 'online' | 'unreachable' | 'auth_failed';

export type JobState = 'standby' | 'printing' | 'paused' | 'complete' | 'cancelled' | 'error';

export interface HeaterReading {
  id: string;
  kind: 'bed' | 'extruder' | 'other';
  temperature: number;
  target: number;
  /** Duty cycle normalised to 0..1 of the heater's max power, when the printer reports it. */
  power: number | null;
  maxPower: number | null;
}

/** A temperature sensor that is not a heater: on the MCU board, on the host or anywhere else. */
export interface SensorReading {
  id: string;
  kind: 'mcu' | 'host' | 'other';
  temperature: number;
}

/**
 * A sensor that tells whether filament is loaded (spec 4.5.10). Some firmwares switch their sensors
 * off outside prints, and an off sensor's reading says nothing (spec 4.10.7).
 */
export interface FilamentSensorReading {
  /** The printer's own name for the sensor. */
  name: string;
  /**
   * `switch` feels whether filament is there. `motion` feels it move, so its "no filament" means
   * the filament stopped: stuck, or gone when no switch sensor says otherwise.
   */
  kind: 'switch' | 'motion';
  enabled: boolean;
  filamentDetected: boolean;
}

/** A power or clock limit the host board runs into (on a Raspberry Pi, what `vcgencmd` reports). */
export type ThrottleFlag =
  | 'under_voltage'
  | 'frequency_capped'
  | 'throttled'
  | 'temperature_limited';

/** The computer the printer software runs on. */
export interface HostHealth {
  cpuTemperature: number | null;
  /** Limits in force now. */
  throttled: ThrottleFlag[];
  /** Limits the host has run into since it started, including those in force now. */
  throttledSinceBoot: ThrottleFlag[];
  /** When the host started, in Unix seconds of its own clock; null when it did not say. */
  bootedAtS: number | null;
}

/** What a stepper driver reports about itself. */
export type DriverFault = 'overheating' | 'overheated' | 'short_circuit';

export interface DriverReading {
  /** The stepper it drives, such as `stepper_x`. */
  id: string;
  /** Only drivers with a temperature sensor report one. */
  temperature: number | null;
  faults: DriverFault[];
}

/** Signs of trouble the printer reports about its own hardware and software (spec 4.13). */
export interface PrinterHealth {
  /** Null when the printer does not report on its host. */
  host: HostHealth | null;
  drivers: DriverReading[];
  /** Warnings of the printer's own software, as it words them. */
  softwareWarnings: string[];
}

/** Why a job is paused, as far as the printer's readings show (spec 4.5.10). */
export type PauseCause = 'runout' | 'jam';

export interface JobSnapshot {
  state: JobState;
  filename: string | null;
  progress: number | null;
  printDurationS: number | null;
  estimatedTotalS: number | null;
  /** Null while the job is not paused or the readings do not show why. */
  pauseCause: PauseCause | null;
  /**
   * The names of the filament sensors `pauseCause` comes from; missing when it is null or the printer
   * does not name them. The farm judges the cause by those of the head that prints (`ownPauseCause`).
   */
  ranOut?: string[];
  /** What Klipper said about the job, such as why it stopped, in its own words; null when nothing. */
  message: string | null;
  /**
   * The names of the objects the printer was told to skip during this job (Klipper's
   * `exclude_object`); null when the printer does not report them.
   */
  excludedObjects: string[] | null;
  /**
   * Millimetres of filament the file has extruded so far, all tools together (Klipper's
   * `print_stats.filament_used`). Klipper divides the flow multiplier out, so it is the file's
   * filament, not what left the spool. Null or missing when the printer does not say.
   */
  filamentUsedMm?: number | null;
  /** The flow multiplier (`M221`, Klipper's `gcode_move.extrude_factor`), 1 for 100 %; null or missing when unknown. */
  extrudeFactor?: number | null;
  /**
   * While the printer prints on after its filament sensor saw the end (F213 design 4.4), the
   * millimetres of filament left before the farm's runout macro pauses it; null or missing otherwise.
   */
  runoutLeftMm?: number | null;
  /**
   * Set when the job's file carries a thumbnail the slicer drew; `modifiedS` is the file's time in
   * Unix seconds, so a new file under the same name has a new picture. Null when the file has none,
   * missing when the printer does not say.
   */
  thumbnail?: { modifiedS: number } | null;
}

/** The rectangle a printer's toolhead may reach, in G-code coordinates and millimetres. */
export interface AxisLimits {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** What an adapter knows about a printer right now, in our own terms. */
export interface PrinterSnapshot {
  connection: ConnectionState;
  klippy: KlippyState | null;
  stateMessage: string | null;
  /** What the printer shows on its display, as `M117` set it; null when nothing. */
  displayMessage: string | null;
  job: JobSnapshot;
  heaters: HeaterReading[];
  sensors: SensorReading[];
  filamentSensors: FilamentSensorReading[];
  /**
   * Whether any stepper motor is powered (Klipper's `stepper_enable`); null when the printer does not
   * say. A powered motor holds its position, so it is on even when nothing moves.
   */
  steppersEnabled: boolean | null;
  /** What the printer reports it can reach; null while it is offline or reports nothing. */
  axisLimits: AxisLimits | null;
  /** The tool the toolhead has now, from 0 (`toolhead.extruder`); null when the printer does not say. */
  activeTool: number | null;
  health: PrinterHealth;
}

/** Set by people: whether the scheduler may use the printer (spec 4.1.2). */
export type PrinterMode = 'auto' | 'manual' | 'out_of_service';

export type TechnicalState =
  | 'offline'
  | 'idle'
  | 'heating'
  | 'printing'
  | 'paused'
  | 'awaiting_clear'
  | 'error';

export type NeedsCheckReason =
  | 'first_connection'
  | 'klipper_error'
  | 'emergency_stop'
  | 'print_failed'
  | 'print_cancelled'
  | 'left_out_of_service'
  | 'unclean_shutdown'
  | 'restart'
  | 'reconnected'
  /** The bed did not reach the farm's target within three times `preheatMin` (M2b spec 5.7). */
  | 'preheat_timeout'
  /** The homing a start sent while the bed heated failed (M2b spec 5.7, step 3). */
  | 'homing_failed'
  /** A bed measurement the farm started by itself failed (bed level 5.8). */
  | 'bed_measurement_failed'
  /** The farm was restored from an archive, so what it knows of the printer is out of date. */
  | 'restored'
  /** The camera saw something on the bed before a start of the farm's (empty bed check). */
  | 'bed_not_empty';

/**
 * Why the manager could not see the printer before its first snapshot online: the manager started
 * again after a clean stop or after an unclean one, or the connection to the printer was lost
 * (spec 4.1.4, 4.7.4, H11).
 */
export type SightRegained = 'restart' | 'unclean_shutdown' | 'reconnected';

/**
 * How long the manager may lose sight of a printer and still let it be without a check (spec 4.1.4,
 * F73): an idle printer that nothing changed on, and a printer found printing or paused. They come
 * from the printer's `linkLossIdleS` and `linkLossPrintingMin` settings.
 */
export interface LinkLossLimits {
  /** The longest loss after which an idle printer that nothing changed on needs no check. */
  idleMs: number;
  /** The longest loss after which a printer found printing or paused is adopted as it is. */
  printingMs: number;
}

/**
 * What a regained sight compares the printer with: what the manager last saw of it online. A whole
 * snapshot will do; after a restart of the manager it is the part that was kept at the clean stop.
 */
export interface SightBefore {
  connection: ConnectionState;
  klippy: KlippyState | null;
  job: Pick<JobSnapshot, 'state' | 'filename'>;
  health: { host: Pick<HostHealth, 'bootedAtS'> | null };
  /**
   * What the printer told of itself at a clean stop of the manager, compared at the next start;
   * null when it was asked and did not answer, absent when it keeps no trail.
   */
  trail?: PrinterTrail | null;
  /** The print the printer had prepared by itself and nothing had used yet; absent without one. */
  preparation?: PrintPreparation;
}

/**
 * What a printer can tell of what happened on it, read at a clean stop of the manager and again at
 * the next start (spec 4.1.4). Each mark is null when the printer did not say.
 */
export interface PrinterTrail {
  /** The id of the newest job in the printer's own history; empty when the history holds none. */
  lastJobId: string | null;
  /**
   * How many messages Klipper has sent to its main board. It only grows while Klipper runs and
   * starts over when Klipper restarts, so a smaller count means Klipper restarted.
   */
  klipperSent: number | null;
  /** A digest of the names and modification times of the config files Klipper reads. */
  config: string | null;
}

/** What changed on a printer between two trails; `unknown` when it could not tell. */
export type TrailChange = 'job' | 'config' | 'klipper' | 'unknown';

/**
 * What changed between the trail kept at a clean stop and the one read at the start, the first of a
 * job, the config and a Klipper restart; null when nothing did. A mark the printer did not give at
 * the stop is skipped, one it gave then and not now cannot be vouched for. Undefined before means
 * the printer keeps no trail, which leaves the decision to the other rules.
 */
export function trailChange(
  before: PrinterTrail | null | undefined,
  now: PrinterTrail | null | undefined,
): TrailChange | null {
  if (before === undefined) return null;
  if (before === null || now === null || now === undefined) return 'unknown';
  let unknown = false;
  const differs = (was: string | number | null, is: string | number | null, changed: boolean) => {
    if (was === null) return false;
    if (is === null) {
      unknown = true;
      return false;
    }
    return changed;
  };
  if (differs(before.lastJobId, now.lastJobId, before.lastJobId !== now.lastJobId)) return 'job';
  if (differs(before.config, now.config, before.config !== now.config)) return 'config';
  const restarted = (now.klipperSent ?? 0) < (before.klipperSent ?? 0);
  if (differs(before.klipperSent, now.klipperSent, restarted)) return 'klipper';
  return unknown ? 'unknown' : null;
}

/**
 * What the manager knows of the time it could not see a printer, handed to the snapshot that decides
 * whether the printer needs a check (spec 4.1.4, H11).
 */
export interface LostSight {
  reason: SightRegained;
  /**
   * How long the manager could not see the printer, from the snapshot where the connection stopped
   * being online, or from the manager's clean stop, to this one; null when nobody timed it, as after
   * an unclean shutdown.
   */
  lostMs: number | null;
  /** What the manager last saw of the printer online before the loss; null when it does not know. */
  before: SightBefore | null;
  /** How long a loss may last for this printer before it needs a check. */
  limits: LinkLossLimits;
  /** The printer's trail read after a restart, compared with the one in `before`. */
  trailNow?: PrinterTrail | null;
}

/**
 * How far apart two boot times of a host may be and still be the same boot: the host gives its boot
 * time as a sample time less its uptime, rounded to the second, so it moves by a second or so.
 */
const SAME_BOOT_TOLERANCE_S = 5;

/** A pause of the printer's job as the farm saw it (spec 4.8.7). */
export interface CurrentPause {
  /** When the farm saw the job go into pause. */
  since: Date;
  /** Why, when the readings showed it while the pause lasted; null when unknown. */
  cause: PauseCause | null;
  /**
   * The paused job's file and its print time, which stands still while the job is paused. A restart
   * tells the same pause by them (spec 4.10.7); null when the readings did not give them.
   */
  filename: string | null;
  printDurationS: number | null;
}

/** Where a person acted on a printer from: the web app, a kiosk, a chat bot or an API token. */
export type ControlVia = 'web' | 'kiosk' | 'bot' | 'api';

/**
 * Who switched a printer from auto to manual by acting on it from the farm, and with what (printer
 * control spec 3.2). `reminded` turns true once the reminder of 3.4 went out, or once a print started
 * after the switch, so it goes out at most once per switch.
 */
export interface ManualByControl {
  /** The person's account; null once it is deleted. A kiosk's actions name the kiosk's account. */
  userId: string | null;
  /** Their name at the time. */
  name: string | null;
  via: ControlVia;
  /** The action that switched it, one of `CONTROL_ACTIONS`. */
  action: string;
  since: Date;
  reminded: boolean;
}

/**
 * Who sent a printer to repair (`out_of_service`), when, from where and why (clear-to-repair spec 4).
 * A switch from the mode button or a screen file gives no reasons.
 */
export interface RepairRecord {
  since: Date;
  /** The person's account; null when nobody is known (the printer's screen) or it was deleted. */
  userId: string | null;
  /** Their name at the time. */
  name: string | null;
  via: ControlVia | 'printer';
  reasons: RepairReason[];
  /** The note given with "Other"; null without one. */
  note: string | null;
}

/**
 * A restart of Klipper a person asked for once the printer is free (F208): the farm waits for the
 * print to end, holds every new start meanwhile and restarts when nothing runs. It never arms one
 * by itself.
 */
export interface ArmedRestart {
  kind: KlipperRestartKind;
  /** The person's account; null once it is deleted. */
  userId: string | null;
  /** Their name at the time. */
  name: string | null;
  since: Date;
}

/** The farm-side state of a printer that survives restarts (spec 4.1). */
export interface PrinterRuntime {
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  /**
   * The file of the job the farm last saw while Klipper was ready; null when it saw none. After an
   * unclean shutdown it tells the job still running from one started while nobody watched (4.7.4).
   */
  lastJobFile: string | null;
  lastKlippy: KlippyState | null;
  /**
   * When the farm saw the last print end and leave its plate to clear (spec 4.1.8), or null when no
   * end is known. It stays until the next print ends.
   */
  finishedAt: Date | null;
  /** The pause of the job while the stored job state is `paused`; null otherwise. */
  pause: CurrentPause | null;
  /** Set while the printer is in manual because a person acted on it from the farm; else null. */
  manualBy: ManualByControl | null;
  /** When a person last acted on it from the farm while `manualBy` holds; null otherwise. */
  lastControlAt: Date | null;
  /** The restart a person armed to run once the printer is free; null for none. */
  restartAfterPrint: ArmedRestart | null;
  /**
   * The filament ran out and the printer printed on after it (F213 design 4.5): set while the farm's
   * runout macro counts, kept after the print ends, until a switched-on sensor reads filament again
   * or a spool change is recorded. No print starts meanwhile.
   */
  filamentOut: boolean;
  /**
   * The head `filamentOut` is about, when its filament sensor watches it alone (untracked filament
   * per head design 11.2); null for the whole printer and while the filament is not out.
   */
  filamentOutTool: number | null;
  /**
   * The printer is empty (untracked filament design 6): a person said nothing is loaded, or its spool
   * went to another printer. No print starts meanwhile. `sensorSeenEmpty` says a switched-on sensor
   * has read no filament since; only then does a sensor reading filament end the mark, so filament
   * left in the sensor when it was set does not end it at once. Null when not empty.
   */
  emptied: EmptyMark | null;
  /**
   * The printer's latest repair: set when it goes out of service, kept after it comes back so the
   * check can say what the repair was for, replaced by the next repair.
   */
  repair: RepairRecord | null;
}

export const initialRuntime: PrinterRuntime = {
  mode: 'manual',
  needsCheck: null,
  everConnected: false,
  plateCleared: true,
  lastJobState: null,
  lastJobFile: null,
  lastKlippy: null,
  finishedAt: null,
  pause: null,
  manualBy: null,
  lastControlAt: null,
  restartAfterPrint: null,
  filamentOut: false,
  filamentOutTool: null,
  emptied: null,
  repair: null,
};

/** A heater counts as warming up while it is more than this far below its target. */
const HEATING_MARGIN_C = 2;

function isWarmingUp(heater: HeaterReading): boolean {
  return heater.target > 0 && heater.temperature < heater.target - HEATING_MARGIN_C;
}

export function technicalState(snapshot: PrinterSnapshot, runtime: PrinterRuntime): TechnicalState {
  if (snapshot.connection !== 'online') {
    return 'offline';
  }
  if (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') {
    return 'error';
  }
  if (snapshot.klippy !== 'ready') {
    return 'offline';
  }
  const { job } = snapshot;
  if (job.state === 'printing') {
    const notMovingYet = job.progress === null || job.progress === 0;
    return notMovingYet && snapshot.heaters.some(isWarmingUp) ? 'heating' : 'printing';
  }
  if (job.state === 'paused') {
    return 'paused';
  }
  if (!runtime.plateCleared) {
    return 'awaiting_clear';
  }
  if (snapshot.heaters.some((heater) => heater.target > 0)) {
    return 'heating';
  }
  return 'idle';
}

/**
 * Why an emergency stop cannot reach Klipper now, or null when it can. Klipper takes one in `ready`
 * and in `startup`, printing or not.
 */
export function emergencyStopRefusal(snapshot: {
  connection: string;
  klippy: string | null;
}): 'offline' | 'already_shut_down' | null {
  if (snapshot.connection !== 'online') return 'offline';
  if (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') return 'already_shut_down';
  return snapshot.klippy === 'ready' || snapshot.klippy === 'startup' ? null : 'offline';
}

/**
 * Whether a restart armed after the print may go now (F208): the printer is reachable and Klipper
 * either runs with no print running or paused, or is stopped in `shutdown` or `error`, where it
 * prints nothing. Klipper on its way up, or out of reach, waits. Whether a start holds the printer is
 * the caller's to check.
 */
export function restartDue(snapshot: {
  connection: string;
  klippy: string | null;
  job: { state: string };
}): boolean {
  if (snapshot.connection !== 'online') return false;
  if (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') return true;
  if (snapshot.klippy !== 'ready') return false;
  return snapshot.job.state !== 'printing' && snapshot.job.state !== 'paused';
}

/**
 * Why a restart of Klipper cannot go now, or null when it can. A restart belongs to a Klipper in
 * `shutdown` or `error`. A firmware restart may also go to a Klipper that is `ready` or in `startup`
 * when the person said it may interrupt what the printer does: it resets the boards, so it stops a
 * print or a command that does not end (F188). A Klipper restart stays for `shutdown` and `error`:
 * it leaves the boards as they are, so it cannot stop anything they run.
 */
export function restartRefusal(
  snapshot: { connection: string; klippy: string | null },
  restart: { kind: KlipperRestartKind; interrupt: boolean } = {
    kind: 'firmware',
    interrupt: false,
  },
): 'offline' | 'not_shut_down' | null {
  if (snapshot.connection !== 'online') return 'offline';
  if (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') return null;
  if (snapshot.klippy !== 'ready' && snapshot.klippy !== 'startup') return 'offline';
  return restart.kind === 'firmware' && restart.interrupt ? null : 'not_shut_down';
}

/**
 * Whether a print started on the printer clears a check with this reason (spec 4.1.4). Only a check
 * for a lost sight does: the printer was not seen to fail, and a start the manager did not send
 * means a person was there. Any other reason waits for a person to return the printer, since a
 * start may also come from a slicer far away.
 */
function clearedByPrintStart(reason: NeedsCheckReason): boolean {
  return reason === 'restart' || reason === 'reconnected';
}

/**
 * Sets the check, keeping the first reason. A check for a lost sight gives way to any other reason,
 * so a print start cannot clear what came after it.
 */
export function latchNeedsCheck(runtime: PrinterRuntime, reason: NeedsCheckReason): PrinterRuntime {
  const current = runtime.needsCheck?.reason;
  return current === undefined || (clearedByPrintStart(current) && !clearedByPrintStart(reason))
    ? { ...runtime, needsCheck: { reason } }
    : runtime;
}

/**
 * Latches what happened to a printer in service. A printer out of service is switched off, repaired
 * and test-printed on purpose, and leaving that mode latches by itself (spec 4.1.4), so a shutdown or
 * a cancelled print on the way would only keep the first, stale reason and hide `left_out_of_service`.
 */
function latchEvent(runtime: PrinterRuntime, reason: NeedsCheckReason): PrinterRuntime {
  return runtime.mode === 'out_of_service' ? runtime : latchNeedsCheck(runtime, reason);
}

const KLIPPY_LATCHES: Partial<Record<KlippyState, NeedsCheckReason>> = {
  shutdown: 'emergency_stop',
  error: 'klipper_error',
};

const JOB_LATCHES: Partial<Record<JobState, NeedsCheckReason>> = {
  cancelled: 'print_cancelled',
  error: 'print_failed',
};

const FINISHED_JOB_STATES: ReadonlySet<JobState> = new Set(['complete', 'cancelled', 'error']);

/**
 * Whether a snapshot can decide a regained sight (spec 4.1.4): only a ready Klipper's job data means
 * something. Until such a snapshot arrives the regained sight waits; a Klipper found in shutdown or
 * error latches with its own reason meanwhile.
 */
export function decidesSight(snapshot: { connection: string; klippy: string | null }): boolean {
  return snapshot.connection === 'online' && snapshot.klippy === 'ready';
}

/**
 * Folds a new adapter snapshot into the runtime state: the needs-check latch (spec 4.1.4) and whether
 * the plate is cleared (spec 4.2.5, 4.2.12). Snapshots taken while offline carry stale data and change
 * nothing, so a network or Moonraker drop never looks like a job transition. `lost` is set while the
 * manager has not seen the printer since it lost sight of it, and only a snapshot that `decidesSight`
 * acts on it. A printer found printing or paused after a loss of at most `limits.printingMs`,
 * after a restart of the manager however long, or after an unclean shutdown with the job it had
 * before, is adopted as it is, and a check kept from an earlier lost sight goes. An idle printer is
 * let be after a loss of at most `limits.idleMs` when nothing changed meanwhile, the time from a clean
 * stop of the manager included. Any other printer is latched, since someone may have printed on it,
 * cleared it or taken it apart while the manager could not see it.
 */
export function applySnapshot(
  runtime: PrinterRuntime,
  snapshot: PrinterSnapshot,
  lost: LostSight | null = null,
  heads: SensorHeads = {},
): PrinterRuntime {
  const next = foldSnapshot(runtime, snapshot, heads);
  if (lost === null || !decidesSight(snapshot)) return next;
  if (plateInUse(snapshot)) {
    if (lost.reason === 'unclean_shutdown') {
      if (sameJob(runtime, snapshot)) return clearLostSight(next);
    } else if (
      lost.reason === 'restart' ||
      lost.lostMs === null ||
      lost.lostMs <= lost.limits.printingMs
    ) {
      return clearLostSight(next);
    }
  } else if (
    unchangedAfterShortLoss(lost, snapshot) &&
    trailChange(lost.before?.trail, lost.trailNow) === null
  ) {
    return next;
  }
  return latchEvent(next, lost.reason);
}

/**
 * Whether the printer runs the job the farm saw last: it was printing or paused that file then.
 * A finished, failed or cancelled job, another file, or a plate that waited means someone may have
 * acted while the manager was down.
 */
function sameJob(runtime: PrinterRuntime, snapshot: PrinterSnapshot): boolean {
  const active = runtime.lastJobState === 'printing' || runtime.lastJobState === 'paused';
  return active && runtime.lastJobFile !== null && runtime.lastJobFile === snapshot.job.filename;
}

/** Drops a check that only says the manager could not see the printer. */
function clearLostSight(runtime: PrinterRuntime): PrinterRuntime {
  const reason = runtime.needsCheck?.reason;
  return reason !== undefined && clearedByPrintStart(reason)
    ? { ...runtime, needsCheck: null }
    : runtime;
}

/**
 * Whether an idle printer came back from a short loss as it was: the same job state and file as
 * before, on a host that did not boot meanwhile. A host that does not say when it booted may have.
 */
function unchangedAfterShortLoss(lost: LostSight, snapshot: PrinterSnapshot): boolean {
  const { before } = lost;
  if (lost.lostMs === null || lost.lostMs > lost.limits.idleMs) return false;
  if (before === null || !decidesSight(before)) return false;
  const bootBefore = before.health.host?.bootedAtS ?? null;
  const bootNow = snapshot.health.host?.bootedAtS ?? null;
  return (
    before.job.state === snapshot.job.state &&
    before.job.filename === snapshot.job.filename &&
    bootBefore !== null &&
    bootNow !== null &&
    Math.abs(bootNow - bootBefore) <= SAME_BOOT_TOLERANCE_S
  );
}

/** How a printer became empty: a person said so, or its spool went to another printer. */
export type EmptyBy = 'by_hand' | 'taken';

/** See `PrinterRuntime.emptied`. */
export interface EmptyMark {
  since: Date;
  by: EmptyBy;
  sensorSeenEmpty: boolean;
}

/** The heads of a printer and which of them each filament sensor watches, by the sensor's name. */
export interface SensorHeads {
  tools?: ReadonlyArray<{ tool: number }>;
  sensorTools?: Record<string, number>;
}

/**
 * The head a filament sensor watches; null for the whole printer, which is what a sensor given to
 * no head, or to one the printer does not have, watches (untracked filament per head design 11.1).
 */
export function sensorHead(printer: SensorHeads, name: string): number | null {
  const tool = printer.sensorTools?.[name];
  return printer.tools?.some((known) => known.tool === tool) === true ? (tool ?? null) : null;
}

/** The filament sensors that speak for these heads: theirs, and those of the whole printer. */
export function sensorsOf(
  printer: SensorHeads & { snapshot: Pick<PrinterSnapshot, 'filamentSensors'> },
  tools: readonly number[],
): FilamentSensorReading[] {
  return printer.snapshot.filamentSensors.filter(({ name }) => {
    const tool = sensorHead(printer, name);
    return tool === null || tools.includes(tool);
  });
}

/**
 * A snapshot whose job is paused for want of filament only by the sensors of the head that prints and
 * of the whole printer (untracked filament per head design 11.2): another head may stand empty while
 * a person pauses the print.
 */
export function ownPauseCause(snapshot: PrinterSnapshot, heads: SensorHeads): PrinterSnapshot {
  const { pauseCause, ranOut } = snapshot.job;
  if (pauseCause === null || ranOut === undefined) return snapshot;
  const own = sensorsOf({ ...heads, snapshot }, [snapshot.activeTool ?? 0]).filter(({ name }) =>
    ranOut.includes(name),
  );
  const jam = own.every(({ kind }) => kind === 'motion');
  const cause = own.length === 0 ? null : jam ? 'jam' : 'runout';
  return cause === pauseCause
    ? snapshot
    : { ...snapshot, job: { ...snapshot.job, pauseCause: cause } };
}

/** What the switched-on switch sensors read: filament, none, or nothing to say. */
export function sensorReading(sensors: readonly FilamentSensorReading[]): 'loaded' | 'none' | null {
  const switches = sensors.filter((sensor) => sensor.kind === 'switch' && sensor.enabled);
  if (switches.length === 0) return null;
  if (switches.every((sensor) => sensor.filamentDetected)) return 'loaded';
  return switches.some((sensor) => !sensor.filamentDetected) ? 'none' : null;
}

/**
 * The head whose filament ran out: the one that prints when it has a sensor of its own; without
 * one, and with no sensor of the whole printer, the head whose sensor reads none. Null for the
 * whole printer.
 */
function headOut(snapshot: PrinterSnapshot, heads: SensorHeads): number | null {
  const active = snapshot.activeTool ?? 0;
  const watched = snapshot.filamentSensors
    .filter(({ kind }) => kind === 'switch')
    .map((sensor) => ({ sensor, tool: sensorHead(heads, sensor.name) }));
  if (watched.some(({ tool }) => tool === active)) return active;
  if (watched.some(({ tool }) => tool === null)) return null;
  return watched.find(({ sensor }) => sensorReading([sensor]) === 'none')?.tool ?? null;
}

/**
 * Sets or clears `filamentOut` from what the printer reports (F213 design 4.5), and ends the empty
 * mark once the sensor read none and then reads filament (untracked filament design 6.4).
 */
function foldFilamentOut(
  runtime: PrinterRuntime,
  snapshot: PrinterSnapshot,
  heads: SensorHeads,
): PrinterRuntime {
  const tool = runtime.filamentOutTool;
  const own = sensorsOf({ ...heads, snapshot }, tool === null ? [] : [tool]);
  // The sensor that would end it may have been given to another head meanwhile; then all of them do.
  const watched = own.some(({ kind }) => kind === 'switch');
  const reading = sensorReading(watched ? own : snapshot.filamentSensors);
  let next = runtime;
  const mark = next.emptied;
  if (mark !== null) {
    if (reading === 'none' && !mark.sensorSeenEmpty) {
      next = { ...next, emptied: { ...mark, sensorSeenEmpty: true } };
    } else if (reading === 'loaded' && mark.sensorSeenEmpty) {
      next = { ...next, emptied: null };
    }
  }
  const counting = (snapshot.job.runoutLeftMm ?? null) !== null;
  if (counting) {
    if (next.filamentOut) return next;
    return { ...next, filamentOut: true, filamentOutTool: headOut(snapshot, heads) };
  }
  if (!next.filamentOut) return next;
  return reading === 'loaded' ? { ...next, filamentOut: false, filamentOutTool: null } : next;
}

/**
 * A spool change was recorded or a person said what is loaded: the printer has filament again (F213
 * design 4.5, untracked filament design 6.4). With a `tool`, that head has, and a runout on another
 * one stays.
 */
export function filamentLoaded(runtime: PrinterRuntime, tool?: number): PrinterRuntime {
  if (!runtime.filamentOut && runtime.emptied === null) return runtime;
  const { filamentOutTool: out } = runtime;
  if (tool !== undefined && out !== null && out !== tool) return runtime;
  return { ...runtime, filamentOut: false, filamentOutTool: null, emptied: null };
}

/** Marks the printer empty from `since` (untracked filament design 6). */
export function markEmpty(runtime: PrinterRuntime, since: Date, by: EmptyBy): PrinterRuntime {
  return { ...runtime, emptied: { since, by, sensorSeenEmpty: false } };
}

function foldSnapshot(
  runtime: PrinterRuntime,
  snapshot: PrinterSnapshot,
  heads: SensorHeads,
): PrinterRuntime {
  if (snapshot.connection !== 'online') {
    return runtime;
  }
  let next = runtime;
  if (!next.everConnected) {
    next = latchNeedsCheck({ ...next, everConnected: true }, 'first_connection');
  }

  if (snapshot.klippy !== next.lastKlippy) {
    const reason = snapshot.klippy === null ? undefined : KLIPPY_LATCHES[snapshot.klippy];
    if (reason !== undefined) {
      next = latchEvent(next, reason);
    }
    next = { ...next, lastKlippy: snapshot.klippy };
  }

  // Job data is only meaningful while Klipper is ready; otherwise it is what Moonraker last cached.
  if (snapshot.klippy !== 'ready') {
    return next;
  }
  next = foldFilamentOut(next, snapshot, heads);

  const jobState = snapshot.job.state;
  const previous = next.lastJobState;
  if (jobState !== previous) {
    const wasActive = previous === 'printing' || previous === 'paused';
    if (FINISHED_JOB_STATES.has(jobState)) {
      next = { ...next, plateCleared: false };
      const reason = JOB_LATCHES[jobState];
      if (reason !== undefined) {
        next = latchEvent(next, reason);
      }
    } else if (jobState === 'standby' && wasActive) {
      // A print that disappears without finishing was aborted: a Klipper restart, a host reboot, an
      // emergency stop, or a firmware that resets the file on cancel (spec 4.10.5). The plate holds
      // whatever was printed so far.
      next = latchEvent({ ...next, plateCleared: false }, 'print_failed');
    } else if (jobState === 'printing' && previous !== 'paused') {
      // The manager dispatches nothing to a latched printer, so this start came from elsewhere.
      const reason = next.needsCheck?.reason;
      const checked = reason !== undefined && clearedByPrintStart(reason);
      next = { ...next, plateCleared: true, needsCheck: checked ? null : next.needsCheck };
    }
    next = { ...next, lastJobState: jobState };
  }
  if (snapshot.job.filename !== next.lastJobFile) {
    next = { ...next, lastJobFile: snapshot.job.filename };
  }
  return next;
}

/** A person's change of the mode; it forgets a switch to manual by control (printer control spec 3.2). */
/**
 * Switches the mode. Going out of service records `repair`, null when nobody said who; switching to
 * the mode that is already on keeps the record it has. Leaving out of service latches the check
 * `left_out_of_service` and keeps the record for it.
 */
export function setMode(
  runtime: PrinterRuntime,
  mode: PrinterMode,
  repair: RepairRecord | null = null,
): PrinterRuntime {
  const entering = mode === 'out_of_service' && runtime.mode !== 'out_of_service';
  const next = {
    ...runtime,
    mode,
    manualBy: null,
    lastControlAt: null,
    repair: entering ? repair : runtime.repair,
  };
  return runtime.mode === 'out_of_service' && mode !== 'out_of_service'
    ? latchNeedsCheck(next, 'left_out_of_service')
    : next;
}

export function clearNeedsCheck(runtime: PrinterRuntime): PrinterRuntime {
  return { ...runtime, needsCheck: null };
}

/** A person took the print off the bed (spec 4.2.5). A check the printer waits for stays. */
export function clearPlate(runtime: PrinterRuntime): PrinterRuntime {
  return { ...runtime, plateCleared: true };
}

/**
 * Whether a print is on the bed right now: running, heating up for its start or paused. Its plate
 * cannot be cleared. An offline printer's job data is stale, so it says nothing either way.
 */
export function plateInUse(snapshot: PrinterSnapshot): boolean {
  return (
    snapshot.connection === 'online' &&
    snapshot.klippy === 'ready' &&
    (snapshot.job.state === 'printing' || snapshot.job.state === 'paused')
  );
}

/** What heat on a printer is read from; clients hold the same view with looser types. */
interface HeatView {
  snapshot: {
    connection: string;
    klippy: string | null;
    job: { state: string };
    heaters: Array<{ target: number }>;
  };
}

/** Why a print cannot be resumed from the manager now, or null when it can. */
export function resumeRefusal(snapshot: PrinterSnapshot): 'offline' | 'not_paused' | null {
  if (!decidesSight(snapshot)) return 'offline';
  return snapshot.job.state === 'paused' ? null : 'not_paused';
}

/**
 * Why every heater of a printer cannot be switched off now, or null when it can (M2b spec 5.3): only
 * heat with nothing behind it goes. `openRun` says whether a run of the manager's is under way.
 */
export function heatersOffRefusal(
  view: HeatView,
  openRun: boolean,
): 'offline' | 'printing' | 'paused' | 'start_in_progress' | 'not_heating' | null {
  const { snapshot } = view;
  if (!decidesSight(snapshot)) return 'offline';
  if (snapshot.job.state === 'printing') return 'printing';
  if (snapshot.job.state === 'paused') return 'paused';
  if (openRun) return 'start_in_progress';
  return snapshot.heaters.some((heater) => heater.target > 0) ? null : 'not_heating';
}

/**
 * Whether a heater keeps a target with nothing behind it: no job on the printer and no run of the
 * manager's, as after a job that failed and left its heaters on, or a heater set by hand.
 */
export function strayHeat(view: HeatView, openRun: boolean): boolean {
  return heatersOffRefusal(view, openRun) === null;
}

/**
 * What a printer in reach is busy with when it is not a print, so that "heating" counts only a print
 * warming up wherever printers are counted by state (F96). `measuring` says a controlled bed
 * measurement runs on the printer: it is `measuring_bed` while it heats and between its steps, when
 * nothing heats. Otherwise heat with no job and no run behind it (`strayHeat`) is `stray_heat`. Null
 * leaves the technical state to say it.
 */
export function otherHeat(
  state: string,
  measuring: boolean,
  stray: boolean,
): 'measuring_bed' | 'stray_heat' | null {
  if (measuring && (state === 'heating' || state === 'idle')) return 'measuring_bed';
  return state === 'heating' && stray ? 'stray_heat' : null;
}

/** The console line a printer's own print preparation ends with, after Klipper's `//` if any. */
const PRINT_PREPARED = /^(?:\/\/\s*)?print prepared$/;

/**
 * Whether a console line says the printer has prepared a print by itself (F139). A Creality printer
 * that starts a file from its own screen first homes, heats the bed and the nozzle and wipes the
 * nozzle, then its stock `PRINT_PREPARED` macro writes this line and the file runs.
 */
export function printPrepared(line: string): boolean {
  return PRINT_PREPARED.test(line.trim());
}

/**
 * How long Klipper keeps a preparation for the next print (`FORGET_PREPARATION_S`). Any heat on the
 * printer up to then counts as the preparation's; later only heat at the targets it left does.
 */
export const PREPARATION_HEAT_MS = FORGET_PREPARATION_S * 1000;

/** A print the printer prepared by itself (`printPrepared`) that no print has used yet. */
export interface PrintPreparation {
  /** When it wrote that the print is prepared. */
  at: Date;
  /** The targets it left its heaters at, by heater id. */
  targets: Readonly<Record<string, number>>;
}

/** What a heater is set to, by its id. */
type HeaterTargets = {
  snapshot: Omit<HeatView['snapshot'], 'heaters'> & {
    heaters: Array<{ id: string; target: number }>;
  };
};

/**
 * Whether every heater that is on stands where the printer's own preparation left it, or where the
 * farm set it since (`ours`, by heater id): nobody has set any heat of their own.
 */
export function heatAsPrepared(
  view: HeaterTargets,
  { targets }: PrintPreparation,
  ours: ReadonlyMap<string, number> | null,
): boolean {
  return view.snapshot.heaters.every(
    ({ id, target }) => target === 0 || target === targets[id] || target === ours?.get(id),
  );
}

/**
 * Whether stray heat on a printer is its own preparation for a print, not heat a person or a failed
 * job left (F139). A service file started from the printer's screen prints nothing, so it leaves
 * that heat on for the print the farm starts next, however long the farm takes to choose it: after
 * `PREPARATION_HEAT_MS` Klipper has forgotten the preparation, and the print does all of it again.
 */
export function preparationHeat(
  view: HeaterTargets,
  openRun: boolean,
  preparation: PrintPreparation | null,
  now: Date,
  ours: ReadonlyMap<string, number> | null = null,
): boolean {
  if (preparation === null || !strayHeat(view, openRun)) return false;
  const since = now.getTime() - preparation.at.getTime();
  return (since >= 0 && since <= PREPARATION_HEAT_MS) || heatAsPrepared(view, preparation, ours);
}

/**
 * What stands behind the heat of a printer that has no job and no run, by its view:
 * `filament_change` while a person is led through one (`PrinterView.filamentChange`), `preparation`
 * until `preparedUntil` (`PrinterView.preparedUntil`), `stray` otherwise. Null for a printer without
 * such heat.
 */
export function heatWithoutPrint(
  view: HeatView & { preparedUntil?: Date | string | null; filamentChange?: object | null },
  openRun: boolean,
  now: Date,
): 'filament_change' | 'preparation' | 'stray' | null {
  if (!strayHeat(view, openRun)) return null;
  if (view.filamentChange != null) return 'filament_change';
  const until = view.preparedUntil;
  return until != null && now.getTime() < new Date(until).getTime() ? 'preparation' : 'stray';
}

/**
 * Whether the heat on a printer is the farm's own, set while the printer waits for the rest of its
 * visit (rethink spec 7.3a): no job and no run behind it, and every heater at the target the farm
 * holds for it (`ours`, by heater id; 0 for one it holds none for). The start that follows heats on
 * from it.
 */
export function farmWaitHeat(
  view: HeaterTargets,
  openRun: boolean,
  ours: ReadonlyMap<string, number> | null,
): boolean {
  if (ours === null || !strayHeat(view, openRun)) return false;
  return view.snapshot.heaters.every((heater) => heater.target === (ours.get(heater.id) ?? 0));
}

/**
 * Whether a print may start on this printer now, in any mode but `out_of_service`: it is idle, or it
 * heats only the beds the farm set, to exactly the farm's targets, during the farm's own pre-heat (M2b
 * plan R15). `ourBedTargets` are those targets by heater id; null when the farm set none.
 * `ignoreStrayHeat` is a person's word to start over stray heat: any target will do then (spec 5.6).
 * `inRepair` is a person's word to print on a printer out of service, such as a test print after a
 * fix (start in repair spec 2): the mode then refuses nothing, and everything else still does.
 */
export function readyForCommand(
  view: Pick<PrinterView, 'mode' | 'needsCheck' | 'state' | 'snapshot'>,
  ourBedTargets: ReadonlyMap<string, number> | null,
  ignoreStrayHeat = false,
  inRepair = false,
): boolean {
  if ((view.mode === 'out_of_service' && !inRepair) || view.needsCheck !== null) return false;
  if (view.state === 'idle') return true;
  const { job, heaters } = view.snapshot;
  if (view.state !== 'heating') return false;
  if (job.state === 'printing' || job.state === 'paused') return false;
  if (ignoreStrayHeat) return true;
  if (ourBedTargets === null) return false;
  return heaters.every((heater) => heater.target === (ourBedTargets.get(heater.id) ?? 0));
}

/** Whether the scheduler may start something on this printer now (spec 4.1.3). */
export function canDispatch(snapshot: PrinterSnapshot, runtime: PrinterRuntime): boolean {
  return (
    runtime.mode === 'auto' &&
    runtime.needsCheck === null &&
    runtime.plateCleared &&
    technicalState(snapshot, runtime) === 'idle'
  );
}
