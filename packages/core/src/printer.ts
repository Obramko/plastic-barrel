/** Klipper's own state as Moonraker reports it. */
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
export type PauseCause = 'runout';

export interface JobSnapshot {
  state: JobState;
  filename: string | null;
  progress: number | null;
  printDurationS: number | null;
  estimatedTotalS: number | null;
  /** Null while the job is not paused or the readings do not show why. */
  pauseCause: PauseCause | null;
}

/** What an adapter knows about a printer right now, in our own terms. */
export interface PrinterSnapshot {
  connection: ConnectionState;
  klippy: KlippyState | null;
  stateMessage: string | null;
  job: JobSnapshot;
  heaters: HeaterReading[];
  sensors: SensorReading[];
  filamentSensors: FilamentSensorReading[];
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
  | 'reconnected';

/**
 * Why the manager could not see the printer before its first snapshot online: the manager started
 * again, or the connection to the printer was lost (spec 4.1.4, H11).
 */
export type SightRegained = 'restart' | 'reconnected';

/** The farm-side state of a printer that survives restarts (spec 4.1). */
export interface PrinterRuntime {
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastKlippy: KlippyState | null;
  /**
   * When the farm saw the last print end and leave its plate to clear (spec 4.1.8), or null when no
   * end is known. It stays until the next print ends.
   */
  finishedAt: Date | null;
}

export const initialRuntime: PrinterRuntime = {
  mode: 'auto',
  needsCheck: null,
  everConnected: false,
  plateCleared: true,
  lastJobState: null,
  lastKlippy: null,
  finishedAt: null,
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
 * Folds a new adapter snapshot into the runtime state: the needs-check latch (spec 4.1.4) and whether
 * the plate is cleared (spec 4.2.5, 4.2.12). Snapshots taken while offline carry stale data and change
 * nothing, so a network or Moonraker drop never looks like a job transition. `regained` is set on the
 * first snapshot online after the manager could not see the printer: then a printer that is not
 * printing or paused is latched, since someone may have printed on it, cleared it or taken it apart
 * meanwhile, and one printing or paused is adopted as it is.
 */
export function applySnapshot(
  runtime: PrinterRuntime,
  snapshot: PrinterSnapshot,
  regained: SightRegained | null = null,
): PrinterRuntime {
  const next = foldSnapshot(runtime, snapshot);
  if (regained === null || snapshot.connection !== 'online' || plateInUse(snapshot)) return next;
  return latchEvent(next, regained);
}

function foldSnapshot(runtime: PrinterRuntime, snapshot: PrinterSnapshot): PrinterRuntime {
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
  return next;
}

export function setMode(runtime: PrinterRuntime, mode: PrinterMode): PrinterRuntime {
  const next = { ...runtime, mode };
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

/** Whether the scheduler may start something on this printer now (spec 4.1.3). */
export function canDispatch(snapshot: PrinterSnapshot, runtime: PrinterRuntime): boolean {
  return (
    runtime.mode === 'auto' &&
    runtime.needsCheck === null &&
    runtime.plateCleared &&
    technicalState(snapshot, runtime) === 'idle'
  );
}
