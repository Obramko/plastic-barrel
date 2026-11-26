import type { Clock } from '../clock.ts';
import type { LeaseHolder, LightEngine, WantedLight } from './engine.ts';
import type { LightLevel, LightTuning, ResolvedLight } from './light.ts';

/** What a light is, or is to be: on with a level, or off. */
export interface LightState {
  on: boolean;
  /** The level of a light that is on; null when it is off or the kind has no level. */
  level: LightLevel | null;
}

/** Switches one light. Kind-specific drivers live in the adapters. */
export interface LightDriver {
  /** The light as it is now, or null when its kind cannot be read (a pair of macros). */
  read(): Promise<LightState | null>;
  /** Rejects when the device refuses or cannot be reached. */
  set(state: LightState): Promise<void>;
  /**
   * Whether the light takes a colour, as far as its device is known now: false for an LED with a
   * white channel alone. Null, or no such method, when the device does not tell.
   */
  takesColour?(): boolean | null;
}

/**
 * `not_responding`: an "on" failed twice, or a light is not found on its printer; `stuck_on`: an
 * "off" has failed for three minutes (camera light spec, section 9).
 */
export type LightHealth = 'ok' | 'not_responding' | 'stuck_on';

/** Why a light is not ok (camera light spec, section 9). */
export interface LightReason {
  /** `not_found`: the device does not have the light. `failed`: any other failure. */
  code: 'not_found' | 'failed';
  /**
   * For `not_found`, the name the device lacks, such as `case_light`. For `failed`, the device's or
   * the connection's message, such as `Not connected`. Null when it is not known.
   */
  detail: string | null;
}

/**
 * A driver's answer that the light is not on the device at all, such as a pin the printer does not
 * list. Nothing is retried for it: the light is marked not responding until the wanted state changes
 * or the printer connects again.
 */
export class LightMissingError extends Error {
  /** The name the device lacks, such as a pin; null when the driver does not know it. */
  readonly target: string | null;

  constructor(message: string, target: string | null = null) {
    super(message);
    this.target = target;
  }
}

/** Timers the runner needs, injected so tests control time. */
export interface Scheduler {
  /** Runs `fn` after `ms`; returns a function that cancels it. */
  after(ms: number, fn: () => void): () => void;
}

/** The real timers, for production wiring only. */
export const timerScheduler: Scheduler = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** One command to a light, for the printer's event log (spec 9). */
export interface LightLogEvent {
  lightId: string;
  printerIds: string[];
  action: 'on' | 'off';
  level: LightLevel | null;
  /** Why it was sent: the wanted state's reason, or `settle` for the check after a connection. */
  reason: WantedLight['reason'] | 'settle' | 'enforce' | 'retire';
  /** Who held leases on the light when it was sent. */
  holders: LeaseHolder[];
  ok: boolean;
  /** The device's message when it failed. */
  error: string | null;
}

/** How a light can be reached, as the runner needs to know it. */
export interface AttachOptions {
  /**
   * The printer whose connection the driver goes through, so `printerConnected` reaches it; null for
   * a light reached directly (WLED over HTTP).
   */
  via: string | null;
  /** Whether the light can be reached now, so the check of section 6 runs at once. */
  reachable: boolean;
}

/** What a light's driver is built from: two lights alike here switch the same device. */
export function lightDevice(light: ResolvedLight): string {
  return JSON.stringify([light.kind, light.params, light.drivingPrinterId]);
}

/** A light that was detached and still fails to go off, by the name it had. */
export interface RetiredLight {
  name: string;
  printerIds: string[];
}

/** Turns what the engine wants into driver calls, with the retries and controls of the spec. */
export interface LightRunner {
  /** Starts running a light, or takes its new driver and tuning when it runs already. */
  attach(
    light: ResolvedLight,
    driver: LightDriver,
    tuning: LightTuning,
    options: AttachOptions,
  ): void;
  /**
   * Stops running a light. A light the manager may have turned on is switched off through the driver
   * it had, so a changed descriptor does not leave the old pin burning. A failed "off" is retried on
   * the schedule of an automatic "off" until it works, the device says it has no such light, a new
   * light takes over the same device or `dropPrinter` ends it. Resolves after the first attempt, or
   * after `RETIRE_WAIT_MS` when that attempt stands in the printer's queue; it goes on regardless.
   */
  detach(lightId: string): Promise<void>;
  /**
   * A printer's connection came up: a command that failed is sent again now, and a light the
   * manager owns (manager only or enforced), in auto with nobody looking, is read and switched off
   * when it is on or cannot be read (spec 6). Lights being retired through it are tried at once.
   */
  printerConnected(printerId: string): void;
  /**
   * A printer left the farm: lights retired through it are given up, and so is a light reached
   * directly once none of its printers is left.
   */
  dropPrinter(printerId: string): void;
  health(lightId: string): LightHealth;
  /**
   * Why the light is not ok: its most recent failed command or failed read. Null exactly when its
   * health is `ok`.
   */
  reason(lightId: string): LightReason | null;
  /** Whether the light is on as far as the manager knows; null when it does not know. */
  isOn(lightId: string): boolean | null;
  /**
   * The level the light burns at as far as the manager knows: what it last sent or read. While a
   * light wanted on is not known to be on yet, the level it is being switched on at. Null when it
   * is off, unknown, failing, or its kind has no level.
   */
  level(lightId: string): LightLevel | null;
  /** Whether a running light takes a colour, as its driver tells; null when it does not tell. */
  takesColour(lightId: string): boolean | null;
  /** The turn-on delay a light runs with, in seconds; 0 for a light that does not run. */
  onDelayS(lightId: string): number;
  /**
   * Waits until every one of these lights that is wanted on has been on for its full turn-on delay,
   * or has failed. Resolves with the lights that failed; rejects when `signal` aborts.
   */
  waitReady(lightIds: string[], signal?: AbortSignal): Promise<{ failed: string[] }>;
  onHealth(listener: (lightId: string, health: LightHealth) => void): () => void;
  /** Called after a light's known state changed (on, off, unknown). */
  onState(listener: (lightId: string) => void): () => void;
  /** The detached lights whose "off" has failed for three minutes (spec 9). */
  stuckRetired(): RetiredLight[];
  /** Called when a detached light enters or leaves `stuckRetired`. */
  onRetiredStuck(listener: (light: RetiredLight) => void): () => void;
  /** Cancels every timer; for shutting down. */
  stop(): void;
}

/** Retry after a failed "on" (spec 9: once, after 5 s). */
const ON_RETRY_MS = 5_000;
/** Retries after a failed "off": 10 s, 30 s, 1 min, then every minute (spec 9). */
const OFF_RETRY_MS = [10_000, 30_000, 60_000];
const OFF_RETRY_EVERY_MS = 60_000;
/** How long an "off" may fail before the light counts as stuck on (spec 9). */
const STUCK_AFTER_MS = 180_000;
/** How often an enforced light is checked (spec 6). */
export const ENFORCE_EVERY_MS = 30_000;
/**
 * How long `detach` waits for its first "off". A printer answers G-code only after what it is running
 * (a bed heating, a mesh being probed), which can take many minutes, and a reload must not wait that
 * long. Ten seconds is what a printer that answers at all needs.
 */
const RETIRE_WAIT_MS = 10_000;

interface Failure {
  /** What the failed command wanted. */
  want: boolean;
  /** When the first command of this run failed. */
  since: number;
  attempts: number;
  /** The retry timer fired, so the next evaluation may send again. */
  due: boolean;
  /** An "on" that failed twice, or a manual command: no more retries until the wanted state changes. */
  gaveUp: boolean;
}

interface Track {
  light: ResolvedLight;
  driver: LightDriver;
  tuning: LightTuning;
  via: string | null;
  /** The light as the last successful command or read left it; null when unknown. */
  known: { on: boolean; level: LightLevel | null } | null;
  /** The manager may have turned it on and has not turned it off since. */
  mayBeOn: boolean;
  /** When an "on" last succeeded, for the turn-on delay. */
  onSince: number | null;
  /** "Together": the light was on already when looking started, so the manager leaves it. */
  leftAlone: boolean;
  busy: boolean;
  /** The command in flight, settled when its answer has been handled. */
  sending: Promise<void> | null;
  /** Something changed while a command was in flight; evaluate again afterwards. */
  again: boolean;
  /** A connection came up while the light was busy; run the check of section 6 afterwards. */
  settlePending: boolean;
  failure: Failure | null;
  health: LightHealth;
  /** The most recent failure of a command or a read; cleared when the light answers again. */
  reason: LightReason | null;
  cancelRetry: (() => void) | null;
  cancelStuck: (() => void) | null;
  cancelWake: (() => void) | null;
  cancelEnforce: (() => void) | null;
  waiters: Set<() => void>;
}

/** A light that no longer runs in this form and may still be on. */
interface Retiring {
  light: ResolvedLight;
  driver: LightDriver;
  via: string | null;
  /** The printers that still hear about it, for the log. */
  printerIds: string[];
  attempts: number;
  /** When the "off" first failed, the light's own failures before it was detached included. */
  since: number | null;
  stuck: boolean;
  busy: boolean;
  /** Its printer connected during an attempt; try again as soon as it ends. */
  again: boolean;
  cancelRetry: (() => void) | null;
  cancelStuck: (() => void) | null;
  /** Ends the wait of `detach`. */
  firstDone: (() => void) | null;
}

function sameLevel(a: LightLevel | null, b: LightLevel | null): boolean {
  return a?.brightnessPct === b?.brightnessPct && a?.colour === b?.colour;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The longest detail a reason keeps, so a long device answer stays one line on a desk screen. */
const DETAIL_MAX = 200;

/** What an error says about why a light failed. */
function reasonOf(error: unknown): LightReason {
  const missing = error instanceof LightMissingError;
  const text = (missing ? (error.target ?? '') : message(error)).trim();
  const detail =
    text === '' ? null : text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text;
  return { code: missing ? 'not_found' : 'failed', detail };
}

function sameReason(a: LightReason | null, b: LightReason | null): boolean {
  return a?.code === b?.code && a?.detail === b?.detail;
}

export function createLightRunner(options: {
  engine: LightEngine;
  clock: Clock;
  schedule: Scheduler;
  log: (event: LightLogEvent) => void;
}): LightRunner {
  const { engine, clock, schedule, log } = options;
  const tracks = new Map<string, Track>();
  /** Apart from the tracks: a new light with the same id may run while the old one is switched off. */
  const retiring = new Set<Retiring>();
  const healthListeners = new Set<(lightId: string, health: LightHealth) => void>();
  const stateListeners = new Set<(lightId: string) => void>();
  const retiredStuckListeners = new Set<(light: RetiredLight) => void>();
  const now = () => clock.now().getTime();

  const stopEngine = engine.onChange((lightIds) => {
    for (const id of lightIds) evaluate(id);
  });

  const setHealth = (track: Track, health: LightHealth) => {
    if (track.health === health) return;
    track.health = health;
    for (const listener of healthListeners) listener(track.light.id, health);
  };

  const stateChanged = (track: Track) => {
    for (const waiter of [...track.waiters]) waiter();
    for (const listener of stateListeners) listener(track.light.id);
  };

  const wake = (track: Track, wanted: WantedLight) => {
    track.cancelWake?.();
    track.cancelWake = null;
    if (wanted.until === null) return;
    const id = track.light.id;
    track.cancelWake = schedule.after(Math.max(0, wanted.until.getTime() - now()), () => {
      if (tracks.get(id) === track) evaluate(id);
    });
  };

  const enforce = (track: Track) => {
    track.cancelEnforce?.();
    track.cancelEnforce = null;
    if (track.tuning.control !== 'enforced') return;
    const id = track.light.id;
    track.cancelEnforce = schedule.after(ENFORCE_EVERY_MS, () => {
      if (tracks.get(id) !== track) return;
      enforce(track);
      if (track.busy || track.failure !== null) return;
      void inspect(track);
    });
  };

  /** Enforced: read the light and correct it when it differs from what the manager wants. */
  const inspect = async (track: Track) => {
    track.busy = true;
    let found: LightState | null = null;
    try {
      found = await track.driver.read();
    } catch {
      found = null;
    }
    track.busy = false;
    if (tracks.get(track.light.id) !== track) return;
    if (settleIfPending(track)) return;
    if (found !== null) {
      const wanted = engine.wanted(track.light.id, track.tuning);
      if (found.on !== wanted.on) {
        // Someone else switched it: what the manager knew no longer holds.
        track.known = { on: found.on, level: found.level };
        if (found.on) track.mayBeOn = true;
        else track.onSince = null;
        command(
          track,
          wanted.on,
          wanted.on ? (wanted.level ?? track.tuning.level) : null,
          'enforce',
        );
        return;
      }
    }
    if (track.again) evaluate(track.light.id);
  };

  /** Runs a connection check that waited for the light to be free; true when one ran. */
  const settleIfPending = (track: Track): boolean => {
    if (!track.settlePending) return false;
    track.settlePending = false;
    settle(track);
    return true;
  };

  const retryLater = (track: Track, manual: boolean) => {
    const failure = track.failure;
    if (failure === null) return;
    // An "on", and any command of a manual mode, is tried twice; an automatic "off" until it works.
    const delay =
      failure.want || manual
        ? failure.attempts === 1
          ? ON_RETRY_MS
          : null
        : (OFF_RETRY_MS[failure.attempts - 1] ?? OFF_RETRY_EVERY_MS);
    if (delay === null) {
      failure.gaveUp = true;
      if (failure.want || manual) setHealth(track, 'not_responding');
      return;
    }
    const id = track.light.id;
    track.cancelRetry?.();
    track.cancelRetry = schedule.after(delay, () => {
      track.cancelRetry = null;
      if (tracks.get(id) !== track || track.failure !== failure) return;
      failure.due = true;
      evaluate(id);
    });
  };

  const clearFailure = (track: Track) => {
    track.cancelRetry?.();
    track.cancelStuck?.();
    track.cancelRetry = null;
    track.cancelStuck = null;
    track.failure = null;
  };

  /** An "off" that still fails three minutes after its first failure leaves the light stuck on. */
  const watchStuck = (track: Track, failure: Failure) => {
    track.cancelStuck?.();
    const id = track.light.id;
    track.cancelStuck = schedule.after(Math.max(0, failure.since + STUCK_AFTER_MS - now()), () => {
      track.cancelStuck = null;
      if (tracks.get(id) === track && track.failure?.want === false) setHealth(track, 'stuck_on');
    });
  };

  const command = (
    track: Track,
    on: boolean,
    level: LightLevel | null,
    reason: LightLogEvent['reason'],
  ) => {
    const id = track.light.id;
    const manual = reason === 'mode_on' || reason === 'mode_off';
    track.busy = true;
    track.again = false;
    if (on) track.mayBeOn = true;
    const event = {
      lightId: id,
      printerIds: [...track.light.printerIds],
      action: on ? ('on' as const) : ('off' as const),
      level,
      reason,
      holders: engine.holders(id),
    };
    track.sending = track.driver.set({ on, level }).then(
      () => {
        log({ ...event, ok: true, error: null });
        track.busy = false;
        track.sending = null;
        if (tracks.get(id) !== track) return;
        clearFailure(track);
        track.reason = null;
        track.known = { on, level };
        if (on) {
          if (track.onSince === null) track.onSince = now();
        } else {
          track.mayBeOn = false;
          track.onSince = null;
        }
        setHealth(track, 'ok');
        stateChanged(track);
        if (!settleIfPending(track)) evaluate(id);
      },
      (error: unknown) => {
        log({ ...event, ok: false, error: message(error) });
        track.busy = false;
        track.sending = null;
        if (tracks.get(id) !== track) return;
        const previous = track.failure;
        const failure: Failure =
          previous !== null && previous.want === on
            ? { ...previous, attempts: previous.attempts + 1, due: false }
            : { want: on, since: now(), attempts: 1, due: false, gaveUp: false };
        track.failure = failure;
        track.known = null;
        track.reason = reasonOf(error);
        if (error instanceof LightMissingError) {
          // A light the device does not have is not on, and asking again will not find it.
          track.mayBeOn = false;
          failure.gaveUp = true;
          track.cancelStuck?.();
          track.cancelStuck = null;
          setHealth(track, 'not_responding');
        } else {
          if (!on && failure.attempts === 1) watchStuck(track, failure);
          retryLater(track, manual);
        }
        stateChanged(track);
        if (!settleIfPending(track) && track.again) evaluate(id);
      },
    );
  };

  /** Compares what the engine wants with what the manager knows and sends what is missing. */
  const evaluate = (id: string) => {
    const track = tracks.get(id);
    if (track === undefined) return;
    if (track.busy) {
      track.again = true;
      return;
    }
    const wanted = engine.wanted(id, track.tuning);
    wake(track, wanted);
    const manual = wanted.reason === 'mode_on' || wanted.reason === 'mode_off';
    const onLevel = wanted.level ?? track.tuning.level;
    const level = wanted.on ? onLevel : null;

    const failure = track.failure;
    if (failure !== null) {
      if (failure.want !== wanted.on) clearFailure(track);
      else if (failure.gaveUp || !failure.due) return;
    }

    if (track.tuning.control === 'together' && !manual) {
      if (wanted.on) {
        if (track.leftAlone) return;
        if (track.mayBeOn && track.known?.on === true) {
          if (!sameLevel(track.known.level, level)) command(track, true, level, wanted.reason);
          return;
        }
        if (track.mayBeOn) {
          command(track, true, level, wanted.reason);
          return;
        }
        void startTogether(track, onLevel, wanted.reason);
        return;
      }
      if (track.leftAlone) {
        // The printer turned it on; it is the printer's to turn off.
        track.leftAlone = false;
        track.known = null;
        track.onSince = null;
        stateChanged(track);
        return;
      }
      if (track.mayBeOn) command(track, false, null, wanted.reason);
      return;
    }

    if (wanted.on) {
      if (track.known?.on === true && sameLevel(track.known.level, level)) return;
      command(track, true, level, wanted.reason);
      return;
    }
    if (manual ? track.known?.on !== false : track.mayBeOn) {
      command(track, false, null, wanted.reason);
    }
  };

  /** "Together", at the start of looking: a light already on is the printer's and is left alone. */
  const startTogether = async (
    track: Track,
    level: LightLevel,
    reason: LightLogEvent['reason'],
  ) => {
    track.busy = true;
    track.again = false;
    let found: LightState | null = null;
    try {
      found = await track.driver.read();
    } catch {
      found = null;
    }
    track.busy = false;
    if (tracks.get(track.light.id) !== track) return;
    if (settleIfPending(track)) return;
    const wanted = engine.wanted(track.light.id, track.tuning);
    if (!wanted.on) {
      if (track.again) evaluate(track.light.id);
      return;
    }
    if (found?.on === true) {
      track.leftAlone = true;
      track.known = { on: true, level: found.level };
      // It was on before anyone looked, so the picture is as good as it gets now.
      track.onSince = now() - track.tuning.onDelayS * 1000;
      stateChanged(track);
      if (track.again) evaluate(track.light.id);
      return;
    }
    command(track, true, level, reason);
  };

  /**
   * The check after a connection (spec 6). The printer may have restarted while it was away, so
   * what the manager knew of the light no longer counts: a manual mode or a lease is sent again,
   * and a manager-owned light in auto with nobody looking is read and switched off when it is on.
   * A light whose read fails is marked not responding and is not switched: the manager does not
   * know that it is on.
   */
  const settle = (track: Track) => {
    if (track.busy) {
      track.settlePending = true;
      return;
    }
    const id = track.light.id;
    track.known = null;
    track.onSince = null;
    // A light the printer had on before is read again, so it is left alone, or not, as it is now.
    track.leftAlone = false;
    const failure = track.failure;
    if (failure !== null) {
      // The connection is back: send again now rather than waiting out the backoff.
      track.cancelRetry?.();
      track.cancelRetry = null;
      failure.due = true;
      failure.gaveUp = false;
      evaluate(id);
      return;
    }
    if (track.tuning.control === 'together' || engine.wanted(id, track.tuning).reason !== 'idle') {
      evaluate(id);
      return;
    }
    track.busy = true;
    track.driver.read().then(
      (found) => {
        track.busy = false;
        if (tracks.get(id) !== track) return;
        if (track.health === 'not_responding') {
          track.reason = null;
          setHealth(track, 'ok');
        }
        if (settleIfPending(track)) return;
        if (found?.on === false) {
          track.known = { on: false, level: null };
          track.mayBeOn = false;
          stateChanged(track);
          evaluate(id);
          return;
        }
        // On, or a kind that cannot be read: switch it off to be sure.
        track.mayBeOn = true;
        if (engine.wanted(id, track.tuning).reason === 'idle') {
          command(track, false, null, 'settle');
        } else {
          evaluate(id);
        }
      },
      (error: unknown) => {
        track.busy = false;
        if (tracks.get(id) !== track) return;
        const previous = track.reason;
        const unchanged = track.health === 'not_responding';
        track.reason = reasonOf(error);
        setHealth(track, 'not_responding');
        // Open screens read the light again when only the reason changed.
        if (unchanged && !sameReason(previous, track.reason)) stateChanged(track);
        if (!settleIfPending(track)) evaluate(id);
      },
    );
  };

  const cancelAll = (track: Track) => {
    track.cancelRetry?.();
    track.cancelStuck?.();
    track.cancelWake?.();
    track.cancelEnforce?.();
    track.cancelRetry = null;
    track.cancelStuck = null;
    track.cancelWake = null;
    track.cancelEnforce = null;
  };

  const setRetiredStuck = (job: Retiring, stuck: boolean) => {
    job.stuck = stuck;
    for (const listener of retiredStuckListeners) {
      listener({ name: job.light.name, printerIds: [...job.printerIds] });
    }
  };

  const endRetire = (job: Retiring) => {
    retiring.delete(job);
    job.cancelRetry?.();
    job.cancelStuck?.();
    job.cancelRetry = null;
    job.cancelStuck = null;
    job.firstDone?.();
    if (job.stuck) setRetiredStuck(job, false);
  };

  /** Like `watchStuck`: three minutes after the first failure the light counts as stuck on. */
  const watchRetiredStuck = (job: Retiring) => {
    job.since ??= now();
    if (job.stuck || job.cancelStuck !== null) return;
    job.cancelStuck = schedule.after(Math.max(0, job.since + STUCK_AFTER_MS - now()), () => {
      job.cancelStuck = null;
      setRetiredStuck(job, true);
    });
  };

  /** One attempt to switch off a retired light, after the command `after` has been answered. */
  const retire = async (job: Retiring, after: Promise<void> | null = null) => {
    job.busy = true;
    job.again = false;
    await after;
    if (!retiring.has(job)) return;
    const event = {
      lightId: job.light.id,
      printerIds: [...job.printerIds],
      action: 'off' as const,
      level: null,
      reason: 'retire' as const,
      holders: engine.holders(job.light.id),
    };
    try {
      await job.driver.set({ on: false, level: null });
      log({ ...event, ok: true, error: null });
      endRetire(job);
    } catch (error) {
      log({ ...event, ok: false, error: message(error) });
      // A light the device does not have is not on.
      if (error instanceof LightMissingError) endRetire(job);
    }
    job.busy = false;
    job.firstDone?.();
    if (!retiring.has(job)) return;
    job.attempts += 1;
    watchRetiredStuck(job);
    if (job.again) {
      void retire(job);
      return;
    }
    const delay = OFF_RETRY_MS[job.attempts - 1] ?? OFF_RETRY_EVERY_MS;
    job.cancelRetry = schedule.after(delay, () => {
      job.cancelRetry = null;
      void retire(job);
    });
  };

  return {
    attach(light, driver, tuning, attachOptions) {
      const existing = tracks.get(light.id);
      if (existing !== undefined) {
        const controlChanged = existing.tuning.control !== tuning.control;
        existing.light = light;
        existing.driver = driver;
        existing.tuning = tuning;
        existing.via = attachOptions.via;
        // A reload with the same control keeps the enforcement timer, so frequent reloads cannot
        // starve the 30-second check.
        if (controlChanged) enforce(existing);
        evaluate(light.id);
        return;
      }
      const track: Track = {
        light,
        driver,
        tuning,
        via: attachOptions.via,
        known: null,
        mayBeOn: false,
        onSince: null,
        leftAlone: false,
        busy: false,
        sending: null,
        again: false,
        settlePending: false,
        failure: null,
        health: 'ok',
        reason: null,
        cancelRetry: null,
        cancelStuck: null,
        cancelWake: null,
        cancelEnforce: null,
        waiters: new Set(),
      };
      tracks.set(light.id, track);
      // The same device under a new name: an old "off" would put out what this light switches on.
      for (const job of retiring) {
        if (lightDevice(job.light) !== lightDevice(light)) continue;
        endRetire(job);
        track.mayBeOn = true;
      }
      enforce(track);
      if (attachOptions.reachable) settle(track);
      else evaluate(light.id);
    },

    async detach(lightId) {
      const track = tracks.get(lightId);
      if (track === undefined) return;
      tracks.delete(lightId);
      cancelAll(track);
      stateChanged(track);
      if (!track.mayBeOn || track.leftAlone) return;
      const job: Retiring = {
        light: track.light,
        driver: track.driver,
        via: track.via,
        printerIds: [...track.light.printerIds],
        attempts: 0,
        since: track.failure?.want === false ? track.failure.since : null,
        // A warning already open stays open: the same light is failing the same way.
        stuck: track.health === 'stuck_on',
        busy: false,
        again: false,
        cancelRetry: null,
        cancelStuck: null,
        firstDone: null,
      };
      retiring.add(job);
      await new Promise<void>((resolve) => {
        const cancelWait = schedule.after(RETIRE_WAIT_MS, () => {
          job.firstDone = null;
          resolve();
        });
        job.firstDone = () => {
          job.firstDone = null;
          cancelWait();
          resolve();
        };
        // An "on" in flight goes first, or it would land after the "off" and leave the light on.
        void retire(job, track.sending);
      });
    },

    printerConnected(printerId) {
      for (const track of tracks.values()) {
        if (track.via === printerId) settle(track);
      }
      for (const job of retiring) {
        if (job.via !== printerId) continue;
        if (job.busy) {
          job.again = true;
          continue;
        }
        job.cancelRetry?.();
        job.cancelRetry = null;
        void retire(job);
      }
    },

    dropPrinter(printerId) {
      for (const job of retiring) {
        job.printerIds = job.printerIds.filter((id) => id !== printerId);
        if (job.via === printerId || job.printerIds.length === 0) endRetire(job);
      }
    },

    health(lightId) {
      return tracks.get(lightId)?.health ?? 'ok';
    },

    reason(lightId) {
      const track = tracks.get(lightId);
      if (track === undefined || track.health === 'ok') return null;
      return track.reason ?? { code: 'failed', detail: null };
    },

    isOn(lightId) {
      return tracks.get(lightId)?.known?.on ?? null;
    },

    level(lightId) {
      const track = tracks.get(lightId);
      if (track === undefined) return null;
      if (track.known?.on === true) return track.known.level;
      if (track.failure !== null || track.leftAlone) return null;
      const wanted = engine.wanted(lightId, track.tuning);
      return wanted.on ? (wanted.level ?? track.tuning.level) : null;
    },

    takesColour(lightId) {
      return tracks.get(lightId)?.driver.takesColour?.() ?? null;
    },

    onDelayS(lightId) {
      return tracks.get(lightId)?.tuning.onDelayS ?? 0;
    },

    waitReady(lightIds, signal) {
      return new Promise((resolve, reject) => {
        const pending = new Set(lightIds);
        const failed = new Set<string>();
        const cleanups: Array<() => void> = [];
        const finish = () => {
          for (const cleanup of cleanups) cleanup();
          resolve({ failed: [...failed] });
        };
        const onAbort = () => {
          for (const cleanup of cleanups) cleanup();
          reject(signal?.reason);
        };
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        cleanups.push(() => signal?.removeEventListener('abort', onAbort));

        const check = (id: string) => {
          if (!pending.has(id)) return;
          const track = tracks.get(id);
          if (track === undefined) {
            failed.add(id);
            pending.delete(id);
            return;
          }
          const wanted = engine.wanted(id, track.tuning);
          if (!wanted.on) {
            pending.delete(id);
            return;
          }
          if (track.failure?.want === true && track.failure.gaveUp) {
            failed.add(id);
            pending.delete(id);
            return;
          }
          if (track.onSince === null) return;
          const readyAt = track.onSince + track.tuning.onDelayS * 1000;
          if (now() >= readyAt) {
            pending.delete(id);
            return;
          }
          const cancel = schedule.after(readyAt - now(), () => {
            check(id);
            if (pending.size === 0) finish();
          });
          cleanups.push(cancel);
        };

        for (const id of lightIds) {
          const track = tracks.get(id);
          if (track === undefined) continue;
          const waiter = () => {
            check(id);
            if (pending.size === 0) finish();
          };
          track.waiters.add(waiter);
          cleanups.push(() => track.waiters.delete(waiter));
        }
        for (const id of lightIds) check(id);
        if (pending.size === 0) finish();
      });
    },

    onHealth(listener) {
      healthListeners.add(listener);
      return () => healthListeners.delete(listener);
    },

    onState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },

    stuckRetired() {
      return [...retiring]
        .filter((job) => job.stuck)
        .map((job) => ({ name: job.light.name, printerIds: [...job.printerIds] }));
    },

    onRetiredStuck(listener) {
      retiredStuckListeners.add(listener);
      return () => retiredStuckListeners.delete(listener);
    },

    stop() {
      stopEngine();
      for (const track of tracks.values()) cancelAll(track);
      for (const job of retiring) endRetire(job);
    },
  };
}
