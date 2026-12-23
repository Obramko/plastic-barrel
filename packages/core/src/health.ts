import type { DriverFault, PrinterSnapshot } from './printer.ts';

/** A kind of trouble a printer reports about itself (spec 4.13). */
export type WarningCondition =
  | 'host_under_voltage'
  | 'host_under_voltage_since_boot'
  | 'host_throttled'
  | 'host_overheating'
  | 'mcu_overheating'
  | 'driver_overheating'
  | 'driver_overheated'
  | 'driver_short_circuit'
  | 'software_warning'
  | 'klipper_shutdown'
  | 'klipper_error'
  | 'bed_out_of_level'
  /** A light the manager owns could not be switched off for three minutes (camera light spec 9). */
  | 'light_stuck_on'
  /** The printer's Spoolman is not the farm's Spoolman (M2a plan R2a). */
  | 'spoolman_mismatch'
  /** A printer with no print kept a heater or its motors on for `leftOnWarnMin` (spec 4.13.6). */
  | 'left_on'
  /**
   * A print has been paused for `leftOnWarnMin` with a nozzle still hot while nobody is on site
   * (notifications design 7.4); `value` is the nozzle's temperature.
   */
  | 'paused_hot_nozzle'
  /**
   * The farm set a paused nozzle back to the target it found before it heated it for a visit, and
   * the print was running by then (preparation spec 4.3); the farm heated it again at once.
   * `subject` is the heater, `value` the temperature it set again.
   */
  | 'nozzle_reset_while_printing';

export type WarningSeverity = 'warning' | 'critical';

/**
 * Where the facts behind a condition come from. A snapshot that cannot know a source (the printer is
 * offline, or Klipper is down and its sensors are stale) neither raises nor clears its conditions.
 */
export type WarningSource =
  | 'host'
  | 'software'
  | 'klippy'
  | 'klipper'
  | 'bed'
  | 'light'
  | 'spoolman'
  | 'idle'
  | 'visit';

export interface PrinterWarning {
  condition: WarningCondition;
  /** What it is about when a printer can have several, such as the stepper or the sensor. */
  subject: string | null;
  severity: WarningSeverity;
  /** The printer's own words, when it gives any. */
  message: string | null;
  /** The measured value, such as a temperature, when there is one. */
  value: number | null;
}

/** What may change in a warning that stays open. */
export type WarningRevision = Partial<Pick<PrinterWarning, 'subject' | 'message' | 'value'>>;

/**
 * What the printer log holds besides warnings: a change of its configuration (spec 4.15), every
 * command to a light, with who held it (camera light spec, section 9), and the moments a person
 * archived or restored the printer.
 */
export type PrinterLogEvent =
  | 'config_changed'
  /** A backup found the printer connected, but it did not send these files; the subject names them. */
  | 'config_unread'
  | 'light_command'
  | 'archived'
  | 'restored'
  /** A print began over the power budget, on a person's word (M2b spec 5.6). */
  | 'start_over_budget'
  /** A person started over heat with nothing behind it (M2b spec 5.6); the subject names them. */
  | 'start_over_heat'
  /**
   * A person started a print on a printer out of service, which stays so (start in repair spec 2);
   * the subject names them.
   */
  | 'start_in_repair'
  /** A print began over the heat of the printer's own preparation for it (F139); nobody decided it. */
  | 'start_over_preparation_heat'
  /** A person pressed the emergency stop; the subject names them. */
  | 'emergency_stop'
  /** A person restarted Klipper from the manager; the subject names them. */
  | 'klipper_restart'
  /** A person restarted Klipper and reset the boards from the manager; the subject names them. */
  | 'firmware_restart'
  /** A person switched every heater off (M2b spec 5.3); the subject names them. */
  | 'heaters_off'
  /** A person resumed a paused print from the manager (M2b spec 6.1); the subject names them. */
  | 'print_resumed'
  /**
   * What a person did to a printer from the farm (printer control spec 9.2); the subject names
   * them, the message says what was sent (an axis and distance, a macro, a temperature) or, for a
   * command the printer refused, its answer. A babystep's value is the Z offset after it.
   */
  | 'print_paused'
  | 'print_cancelled'
  /** A person excluded an object of the print (`EXCLUDE_OBJECT`); the message is its name. */
  | 'object_excluded'
  | 'homed'
  | 'moved'
  /** A person moved an axis by `FORCE_MOVE`; the message is the axis and the distance. */
  | 'force_moved'
  /** A person sent a line of G-code from the console; the message is the line. */
  | 'console'
  | 'motors_off'
  | 'babystep'
  | 'filament_loaded'
  | 'filament_unloaded'
  | 'levelled'
  | 'bed_mesh'
  /**
   * A person measured the bed screws (bed screws 6.1). The message lists the screws out of
   * tolerance with their turns and the bed temperature, its value is the largest difference from the
   * base screw in mm.
   */
  | 'screws_measured'
  | 'cold_pull'
  | 'config_saved'
  | 'macro'
  /** A person set fans' speeds; the message lists each fan with its speed after the presses. */
  | 'fan_set'
  /**
   * A person asked for a restart once the printer is free (F208), or took it back; the subject names
   * them, the message is the kind, `klipper` or `firmware`.
   */
  | 'restart_armed'
  | 'restart_disarmed'
  /**
   * The farm restarted the printer once it was free, as a person had asked (F208); the subject names
   * them, the message is the kind. `failed` when the printer did not take it.
   */
  | 'restart_after_print'
  /**
   * The farm archived in Spoolman a spool that left the printer empty (spec 4.5.15); the subject is
   * Spoolman's id of the spool.
   */
  | 'spool_archived'
  /**
   * The farm wrote to Spoolman what a spool that left the printer really gave; the subject is
   * Spoolman's id of the spool, the message the grams left before, the value the grams left after.
   */
  | 'spool_corrected'
  /** Klipper ran again after it had stopped, whoever restarted it, while the farm saw the printer. */
  | 'klipper_restarted'
  | PrinterLogStretch
  /** A pause of the job, from when the farm saw it begin to its end (spec 4.8.7); the subject is its cause. */
  | 'paused'
  /**
   * The manager deleted a file to keep space free on the printer (M2b spec 3.4); the subject is its
   * path, the message `own` or `others`, the value the free bytes read before the round.
   */
  | 'file_deleted';
/**
 * What lasts on a printer without being a warning, written when it begins and closed when it ends
 * (print history spec, Data and API): `needs_check` from the moment a check latched, its subject the
 * reason, to the moment it was confirmed; `offline` while the farm could not reach the printer, once
 * that took longer than `linkLossIdleS`.
 */
export type PrinterLogStretch = 'needs_check' | 'offline';
/** What an entry of the printer log is about. */
export type PrinterLogCondition = WarningCondition | PrinterLogEvent;
/** `info` marks an entry that is no trouble, such as a configuration change. */
export type PrinterLogSeverity = WarningSeverity | 'info';

/** A warning from the moment it was raised until it is cleared: one entry of the error log. */
export interface OpenWarning extends PrinterWarning {
  id: string;
  raisedAt: Date;
}

interface ConditionRule {
  severity: WarningSeverity;
  source: WarningSource;
  /**
   * Whether it raises a notification. A Klipper shutdown or error does not: it latches the needs-check
   * state, which already notifies with the reason.
   */
  notifies: boolean;
  /**
   * Whether it must stay away for the quiet period before it clears. A condition that cannot flicker
   * clears on the first snapshot that no longer shows it.
   */
  quiet: boolean;
  /**
   * Whether it is among the printer's warnings while it is open. A past event, such as a dip in
   * voltage since the host started, goes to the log and notifies but is not trouble of the moment.
   */
  shown: boolean;
  /**
   * Whether a repeat belongs to the open occurrence; a repeat that does not ends it and starts a new
   * one. Without it, every repeat does.
   */
  same?: (open: PrinterWarning, next: PrinterWarning) => boolean;
  /**
   * How long, in seconds, it must keep showing before it is raised: it is raised only once a later
   * snapshot still shows it at least this long after the first. Without it, the first snapshot
   * raises it.
   */
  confirmS?: number;
}

/** How far two readings of a host's start time may be apart and still name the same boot. */
const SAME_BOOT_S = 60;

function sameBoot(open: PrinterWarning, next: PrinterWarning): boolean {
  return (
    open.value === null || next.value === null || Math.abs(open.value - next.value) <= SAME_BOOT_S
  );
}

function sameMessage(open: PrinterWarning, next: PrinterWarning): boolean {
  return open.message === next.message;
}

const STATE = { quiet: true, shown: true } as const;

/**
 * How long a board must read hot before it counts as overheating (F189). A board heats over
 * minutes, while a sensor that loses power, or Klipper shutting down, can report one wild value. Ten
 * seconds is several of the snapshots a printer sends while its temperatures move, so a reading
 * that a burst repeats within a second does not count, and a board that really overheats warns
 * only ten seconds later.
 */
export const OVERHEAT_CONFIRM_S = 10;

/**
 * No board of a printer reaches this temperature and keeps working: a reading at or above it is a
 * sensor that lost power or contact, not heat (F189). Solder starts to soften well above it.
 */
export const BOARD_TEMPERATURE_MAX_C = 150;
const EVENT = { quiet: false, shown: true, same: sameMessage } as const;

export const WARNING_CONDITIONS: { readonly [C in WarningCondition]: ConditionRule } = {
  host_under_voltage: { severity: 'critical', source: 'host', notifies: true, ...STATE },
  // `value` is when the host started, so a dip notifies once per boot and a brown-out reboot again.
  host_under_voltage_since_boot: {
    severity: 'warning',
    source: 'host',
    notifies: true,
    quiet: false,
    shown: false,
    same: sameBoot,
  },
  host_throttled: { severity: 'warning', source: 'host', notifies: true, ...STATE },
  host_overheating: {
    severity: 'warning',
    source: 'host',
    notifies: true,
    ...STATE,
    confirmS: OVERHEAT_CONFIRM_S,
  },
  mcu_overheating: {
    severity: 'warning',
    source: 'klipper',
    notifies: true,
    ...STATE,
    confirmS: OVERHEAT_CONFIRM_S,
  },
  driver_overheating: { severity: 'warning', source: 'klipper', notifies: true, ...STATE },
  driver_overheated: { severity: 'critical', source: 'klipper', notifies: true, ...STATE },
  driver_short_circuit: { severity: 'critical', source: 'klipper', notifies: true, ...STATE },
  software_warning: { severity: 'warning', source: 'software', notifies: true, ...STATE },
  // A shutdown is a discrete event: it ends when Klipper runs again, and another reason is another.
  klipper_shutdown: { severity: 'critical', source: 'klippy', notifies: false, ...EVENT },
  klipper_error: { severity: 'critical', source: 'klippy', notifies: false, ...EVENT },
  // The bed warning is the farm's to open and close (see `stepBedWarning`), so no snapshot detection
  // lists its source and `update` never clears it. `subject` is the kind of measurement that opened it
  // and `value` the deviation. The farm raises its notification itself, with the numbers.
  bed_out_of_level: {
    severity: 'warning',
    source: 'bed',
    notifies: false,
    quiet: false,
    shown: true,
  },
  // The light service opens and closes it through the farm (`setLightStuck`); `subject` is the
  // light's name. It notifies once when it opens, chat extensions included.
  light_stuck_on: {
    severity: 'warning',
    source: 'light',
    notifies: true,
    quiet: false,
    shown: true,
  },
  // The farm opens and closes it when it compares a spool of the printer's Spoolman with the farm's
  // (`checkSpoolman`). It notifies once when it opens.
  spoolman_mismatch: {
    severity: 'warning',
    source: 'spoolman',
    notifies: true,
    quiet: false,
    shown: true,
  },
  // The farm opens and closes it (`#stepLeftOn`), so no snapshot detection lists its source. It
  // notifies once when it opens, with an audience of its own.
  left_on: {
    severity: 'warning',
    source: 'idle',
    notifies: true,
    quiet: false,
    shown: true,
  },
  // The farm opens and closes it as well (`#stepPausedHeat`).
  paused_hot_nozzle: {
    severity: 'warning',
    source: 'idle',
    notifies: true,
    quiet: false,
    shown: true,
  },
  // The farm opens it after it took its visit heat back from a print that ran by then
  // (`nozzleResetWhilePrinting`) and closes it when the job ends. It notifies once when it opens.
  nozzle_reset_while_printing: {
    severity: 'warning',
    source: 'visit',
    notifies: true,
    quiet: false,
    shown: true,
  },
};

/** Temperatures at or above which a board counts as overheating (spec 13.5: farm settings). */
export interface HealthLimits {
  hostTemperatureC: number;
  mcuTemperatureC: number;
}

export const DEFAULT_HEALTH_LIMITS: HealthLimits = { hostTemperatureC: 80, mcuTemperatureC: 80 };

/**
 * How long a condition must stay away before its warning counts as cleared, so a temperature that
 * hovers at the limit or a flag that flickers makes one log entry and one notification, not dozens.
 */
export const WARNING_QUIET_S = 5 * 60;

export interface Detection {
  warnings: PrinterWarning[];
  /** What this snapshot could tell; conditions from other sources keep their state. */
  sources: ReadonlySet<WarningSource>;
}

const DRIVER_CONDITIONS: Record<DriverFault, WarningCondition> = {
  overheating: 'driver_overheating',
  overheated: 'driver_overheated',
  short_circuit: 'driver_short_circuit',
};

function make(
  condition: WarningCondition,
  details: { subject?: string | null; message?: string | null; value?: number | null } = {},
): PrinterWarning {
  return {
    condition,
    subject: details.subject ?? null,
    severity: WARNING_CONDITIONS[condition].severity,
    message: details.message ?? null,
    value: details.value ?? null,
  };
}

/** The trouble a snapshot shows, judged against `limits`. */
export function detectWarnings(snapshot: PrinterSnapshot, limits: HealthLimits): Detection {
  const warnings: PrinterWarning[] = [];
  const sources = new Set<WarningSource>();
  if (snapshot.connection !== 'online') return { warnings, sources };

  const { host, drivers, softwareWarnings } = snapshot.health;
  if (host !== null) {
    sources.add('host');
    if (host.throttled.includes('under_voltage')) warnings.push(make('host_under_voltage'));
    // A short dip shows only in the since-boot flags, so they count too: once per boot.
    if (host.throttledSinceBoot.includes('under_voltage')) {
      warnings.push(make('host_under_voltage_since_boot', { value: host.bootedAtS }));
    }
    // Which limits apply is in the snapshot's host health; `message` is kept for the printer's words.
    if (host.throttled.some((flag) => flag !== 'under_voltage')) {
      warnings.push(make('host_throttled'));
    }
    if (
      host.cpuTemperature !== null &&
      host.cpuTemperature >= limits.hostTemperatureC &&
      host.cpuTemperature < BOARD_TEMPERATURE_MAX_C
    ) {
      warnings.push(make('host_overheating', { value: host.cpuTemperature }));
    }
  }

  sources.add('software');
  for (const text of softwareWarnings) {
    warnings.push(make('software_warning', { subject: text, message: text }));
  }

  if (snapshot.klippy !== null) {
    sources.add('klippy');
    if (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') {
      warnings.push(
        make(snapshot.klippy === 'shutdown' ? 'klipper_shutdown' : 'klipper_error', {
          message: snapshot.stateMessage,
        }),
      );
    }
  }

  if (snapshot.klippy === 'ready') {
    sources.add('klipper');
    // proc_stats measures the same host as a `temperature_host` sensor, so it wins when it reports.
    const hostMeasured = host !== null && host.cpuTemperature !== null;
    for (const sensor of snapshot.sensors) {
      if (sensor.kind === 'host' && hostMeasured) continue;
      const limit =
        sensor.kind === 'mcu'
          ? limits.mcuTemperatureC
          : sensor.kind === 'host'
            ? limits.hostTemperatureC
            : null;
      if (
        limit !== null &&
        sensor.temperature >= limit &&
        sensor.temperature < BOARD_TEMPERATURE_MAX_C
      ) {
        warnings.push(
          make(sensor.kind === 'mcu' ? 'mcu_overheating' : 'host_overheating', {
            subject: sensor.id,
            value: sensor.temperature,
          }),
        );
      }
    }
    for (const driver of drivers) {
      for (const fault of driver.faults) {
        warnings.push(
          make(DRIVER_CONDITIONS[fault], { subject: driver.id, value: driver.temperature }),
        );
      }
    }
  }
  return { warnings, sources };
}

function keyOf(warning: Pick<PrinterWarning, 'condition' | 'subject'>): string {
  return `${warning.condition}\u0000${warning.subject ?? ''}`;
}

/**
 * The open warnings of one printer. Each condition is one occurrence from when it appears until it
 * has stayed away for `quietS`, however often snapshots repeat it in between. A condition with
 * `confirmS` is raised only once it has kept showing that long; any snapshot without it starts the
 * count again.
 */
export class WarningTracker {
  readonly #open = new Map<string, { warning: OpenWarning; seenAt: Date }>();
  /** Conditions seen but not yet shown long enough to raise, by key, with when they were first seen. */
  readonly #pending = new Map<string, Date>();
  readonly #quietMs: number;

  /** `open` are warnings still open from before, such as after a restart, seen last at `seenAt`. */
  constructor(open: OpenWarning[] = [], seenAt: Date | null = null, quietS = WARNING_QUIET_S) {
    this.#quietMs = quietS * 1000;
    for (const warning of open) {
      this.#open.set(keyOf(warning), { warning, seenAt: seenAt ?? warning.raisedAt });
    }
  }

  /**
   * Folds one detection in. `raised` are new warnings; record each and pass it to `open`. `cleared`
   * have stayed away long enough and are no longer open.
   */
  update(now: Date, detection: Detection): { raised: PrinterWarning[]; cleared: OpenWarning[] } {
    const present = new Set<string>();
    const raised: PrinterWarning[] = [];
    const cleared: OpenWarning[] = [];
    for (const warning of detection.warnings) {
      const key = keyOf(warning);
      if (present.has(key)) continue;
      present.add(key);
      const open = this.#open.get(key);
      const same = WARNING_CONDITIONS[warning.condition].same;
      if (open !== undefined && same !== undefined && !same(open.warning, warning)) {
        this.#open.delete(key);
        cleared.push(open.warning);
        raised.push(warning);
      } else if (open === undefined) {
        if (this.#confirmed(key, warning, now)) raised.push(warning);
      } else open.seenAt = now;
    }
    // A snapshot without it, one that cannot tell (offline, Klipper down) included, starts the count
    // again: the last reading before a printer drops off is not trusted after it comes back.
    for (const key of this.#pending.keys()) if (!present.has(key)) this.#pending.delete(key);
    for (const [key, open] of this.#open) {
      if (present.has(key)) continue;
      const rule = WARNING_CONDITIONS[open.warning.condition];
      if (!detection.sources.has(rule.source)) continue;
      if (rule.quiet && now.getTime() - open.seenAt.getTime() < this.#quietMs) continue;
      this.#open.delete(key);
      cleared.push(open.warning);
    }
    return { raised, cleared };
  }

  /** Whether a condition that needs confirming has kept showing long enough to raise. */
  #confirmed(key: string, warning: PrinterWarning, now: Date): boolean {
    const confirmS = WARNING_CONDITIONS[warning.condition].confirmS;
    if (confirmS === undefined) return true;
    const first = this.#pending.get(key);
    if (first === undefined) {
      this.#pending.set(key, now);
      return false;
    }
    if (now.getTime() - first.getTime() < confirmS * 1000) return false;
    this.#pending.delete(key);
    return true;
  }

  /** Starts an occurrence after it was recorded under `id`. */
  open(warning: PrinterWarning, id: string, raisedAt: Date): void {
    this.#open.set(keyOf(warning), { warning: { ...warning, id, raisedAt }, seenAt: raisedAt });
  }

  /** Ends an open occurrence at the request of its owner and returns it, or null when none is open. */
  close(condition: WarningCondition, subject: string | null): OpenWarning | null {
    const key = keyOf({ condition, subject });
    const open = this.#open.get(key);
    if (open === undefined) return null;
    this.#open.delete(key);
    return open.warning;
  }

  /**
   * Changes the subject, words or value of an open occurrence, such as a bed warning a better
   * measurement took over; its id and the time it was raised stay.
   */
  revise(condition: WarningCondition, subject: string | null, change: WarningRevision): void {
    const key = keyOf({ condition, subject });
    const open = this.#open.get(key);
    if (open === undefined) return;
    this.#open.delete(key);
    open.warning = { ...open.warning, ...change };
    this.#open.set(keyOf(open.warning), open);
  }

  /** The open warnings to show, oldest first; past events are left out (see `shown`). */
  list(): OpenWarning[] {
    return [...this.#open.values()]
      .map((open) => open.warning)
      .filter((warning) => WARNING_CONDITIONS[warning.condition].shown)
      .sort((a, b) => a.raisedAt.getTime() - b.raisedAt.getTime());
  }
}
