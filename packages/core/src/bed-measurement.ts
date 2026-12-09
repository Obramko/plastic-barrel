import type { BedStep, PrinterAdapter } from './adapter.ts';
import {
  BED_PROFILE,
  type BedMeasurement,
  type BedMeasurementTrigger,
  deviationMm,
} from './bed-level.ts';
import type { BedLevelSettings } from './bed-level-settings.ts';
import type { Clock } from './clock.ts';
import type { PowerClaim, PowerGate } from './power-budget.ts';
import type { PrinterRuntime, PrinterSnapshot } from './printer.ts';

/** What a guard reads: the printer as it is now, never as it was planned. */
export interface BedRunState {
  snapshot: PrinterSnapshot;
  runtime: PrinterRuntime;
}

/**
 * The check before every command of a run (bed level 5.9 for a manual run, 6.2a for an automatic
 * one); a failure ends the run as interrupted, with `reason` as its error text.
 */
export type RunGuard = (state: BedRunState) => { ok: true } | { ok: false; reason: string };

export type BedRunPhase =
  | 'waiting_for_power'
  | 'homing'
  | 'heating'
  | 'soaking'
  | 'measuring'
  | 'restoring'
  | 'finishing';

export interface BedRunRequest {
  trigger: BedMeasurementTrigger;
  settings: BedLevelSettings;
  /** The bed temperature, resolved by the caller from the settings and the next plate (5.6). */
  bedTemperatureC: number;
  /** Where the head waits over the bed while it soaks, in bed coordinates. */
  centre: { x: number; y: number };
  /** Leave the heaters on for the plate that follows (5.5); motors still go off. */
  handOver?: boolean;
}

export interface BedRunDeps {
  printerId: string;
  adapter: Required<Pick<PrinterAdapter, 'runBedStep'>> & Pick<PrinterAdapter, 'bedMesh'>;
  state(): BedRunState;
  guard: RunGuard;
  power: PowerGate;
  clock: Clock;
  /** Waits `ms`; rejects at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  onPhase(phase: BedRunPhase): void;
}

export interface BedRunResult {
  measurement: Omit<BedMeasurement, 'id' | 'printerId'>;
  /**
   * Heaters the run turned on and could not switch off because the printer was out of reach; the
   * caller switches them off once the printer is back and idle (5.8).
   */
  offOwed: string[];
}

/** A heater counts as at its target within this many degrees (plan open question 6). */
const AT_TARGET_C = 2;
/** The longest the heaters may take to reach their targets. */
const HEAT_TIMEOUT_MS = 30 * 60_000;
/** How often the runner looks at the printer while it waits for heat or soaks. */
const POLL_MS = 5_000;
/**
 * How long a run waits for a printer that is offline or whose Klipper is not ready before it stops.
 * The Moonraker adapter retries a lost socket after 1, 3, 7, 15, 31 and 61 seconds, so 90 seconds
 * outlast a network outage of up to a minute and the resubscribe after it. Klipper holds the heat by
 * itself meanwhile, so the soak goes on.
 */
export const LINK_GRACE_MS = 90_000;

/** Why a run stops early; `busy` means a print started, so nothing more may be sent. */
class Stop extends Error {
  readonly outcome: 'failed' | 'interrupted';
  readonly busy: boolean;

  constructor(outcome: 'failed' | 'interrupted', message: string, busy = false) {
    super(message);
    this.outcome = outcome;
    this.busy = busy;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The printer cannot take commands now: the link is down or Klipper is not ready. */
function linkDown(state: BedRunState): boolean {
  return state.snapshot.connection !== 'online' || state.snapshot.klippy !== 'ready';
}

/**
 * Runs one controlled bed measurement (bed level 5.3 to 5.5): home, heat, park over the bed, soak,
 * home again at temperature, probe. It always answers with a record:
 * `done`, `failed` with the printer's words, or `interrupted`. Before each command it checks the
 * guard, the cancel signal and that no print runs; once a print runs it sends nothing more, not
 * even heaters off. Every other way out puts the farm's mesh profile away (when it probed) and
 * switches off the heaters it turned on, and no way out sends `SAVE_CONFIG`.
 */
export async function runBedMeasurement(
  request: BedRunRequest,
  deps: BedRunDeps,
  signal: AbortSignal,
): Promise<BedRunResult> {
  const { settings } = request;
  const nozzleC = settings.nozzleTempC;
  let startedAt = deps.clock.now();
  const turnedOn: string[] = [];
  /** The heat the run set, by heater, and the heaters the printer has shown at it since. */
  const setC = new Map<string, number>();
  const shownSet = new Set<string>();
  let homed = false;
  /** Since when the printer has been out of reach, while the run waits for it. */
  let lostAt: number | null = null;
  let probeSent = false;
  let profileBefore: string | null = null;
  let claim: PowerClaim | null = null;
  let measured: {
    matrix: number[][];
    min: BedMeasurement['min'];
    max: BedMeasurement['max'];
  } | null = null;

  const release = () => {
    claim?.release();
    claim = null;
  };
  /**
   * The heat the run set went off or the motors lost their position: Klipper restarted, or its idle
   * timeout ran out. Probing then would measure a bed that is not soaked, or not move at all.
   * `afterLoss` says the printer was just out of reach, which names the cause.
   */
  const restarted = (state: BedRunState, afterLoss: boolean): string | null => {
    const { heaters, steppersEnabled } = state.snapshot;
    // Only a heater the printer showed at its target: the first report after a step may lag.
    const cold = [...shownSet].some(
      (id) => heaters.find((heater) => heater.id === id)?.target === 0,
    );
    const loose = homed && steppersEnabled === false;
    if (!cold && !loose) return null;
    const what = cold && loose ? 'the heaters and the motors' : cold ? 'the heaters' : 'the motors';
    return afterLoss
      ? `Klipper restarted while the link was down: ${what} are off`
      : `${what[0]?.toUpperCase()}${what.slice(1)} went off before the probe: Klipper restarted or its idle timeout ran out`;
  };
  /**
   * The checks before a command and between waits. Answers `false` while the printer is out of reach
   * within `LINK_GRACE_MS`: the run then waits. A print, a cancel and every other guard stop it at once.
   */
  const check = (): boolean => {
    const state = deps.state();
    const job = state.snapshot.job.state;
    if (job === 'printing' || job === 'paused') {
      throw new Stop('interrupted', 'A print started on the printer', true);
    }
    if (signal.aborted) throw new Stop('interrupted', messageOf(signal.reason ?? 'Cancelled'));
    const verdict = deps.guard(state);
    if (linkDown(state)) {
      const now = deps.clock.now().getTime();
      lostAt ??= now;
      if (now - lostAt < LINK_GRACE_MS) return false;
      const reason = verdict.ok ? 'The printer is out of reach' : verdict.reason;
      throw new Stop(
        'interrupted',
        `${reason}; the farm waited ${Math.round((now - lostAt) / 1000)} s for it to come back`,
      );
    }
    for (const heater of state.snapshot.heaters) {
      if (setC.get(heater.id) === heater.target) shownSet.add(heater.id);
    }
    if (lostAt !== null) {
      lostAt = null;
      const why = restarted(state, true);
      if (why !== null) throw new Stop('interrupted', why);
    }
    if (!verdict.ok) throw new Stop('interrupted', verdict.reason);
    return true;
  };
  /** Sleeps one poll, checking again after a cancel so it ends the run. */
  const nap = async (ms: number) => {
    try {
      await deps.sleep(ms, signal);
    } catch {
      check();
    }
  };
  /** Waits until the printer may take a command, or stops the run. */
  const reachable = async () => {
    while (!check()) await nap(POLL_MS);
  };
  /**
   * Sends one step. A step that fails while the link is down waits for it within the grace period
   * and goes again; the probe does not, since the printer may have probed meanwhile.
   */
  const send = async (step: BedStep) => {
    for (;;) {
      await reachable();
      try {
        await deps.adapter.runBedStep(step);
        return;
      } catch (error) {
        if (!linkDown(deps.state())) throw new Stop('failed', messageOf(error));
        if (step.kind === 'probe') {
          throw new Stop(
            'interrupted',
            `The link dropped while the printer probed: ${messageOf(error)}`,
          );
        }
      }
    }
  };
  /** Waits `ms` in steps, checking the printer between them; time without a link counts. */
  const wait = async (ms: number, until?: () => boolean) => {
    for (let left = ms; left > 0; left -= POLL_MS) {
      if (check() && until?.() === true) return true;
      await nap(Math.min(POLL_MS, left));
    }
    await reachable();
    return until?.() ?? true;
  };

  let outcome: { outcome: 'done' } | Stop;
  try {
    deps.onPhase('waiting_for_power');
    try {
      claim = await deps.power.acquire(deps.printerId, 'bed_measurement', signal);
    } catch (error) {
      throw new Stop('interrupted', messageOf(error));
    }
    startedAt = deps.clock.now();

    deps.onPhase('homing');
    await send({ kind: 'home' });
    homed = true;
    // Only a saved profile can be loaded again: a print's adaptive mesh or another one the printer
    // holds only in memory counts as none, so the mesh is cleared afterwards.
    const before = await deps.adapter.bedMesh();
    const active = before?.profileName ?? null;
    profileBefore =
      active === null ||
      active === BED_PROFILE ||
      !Object.hasOwn(before?.savedProfiles ?? {}, active)
        ? null
        : active;

    deps.onPhase('heating');
    const targets = [
      ...deps
        .state()
        .snapshot.heaters.filter((heater) => heater.kind === 'bed')
        .map((heater) => ({ id: heater.id, targetC: request.bedTemperatureC })),
      ...(nozzleC === null ? [] : [{ id: 'extruder', targetC: nozzleC }]),
    ];
    await send({ kind: 'heat', heaters: targets });
    turnedOn.push(...targets.map(({ id }) => id));
    for (const { id, targetC } of targets) setC.set(id, targetC);
    await send({
      kind: 'park',
      x: request.centre.x,
      y: request.centre.y,
      z: settings.soakHeightMm,
    });
    const hot = () =>
      targets.every(({ id, targetC }) => {
        const heater = deps.state().snapshot.heaters.find((one) => one.id === id);
        return heater !== undefined && Math.abs(heater.temperature - targetC) <= AT_TARGET_C;
      });
    if (!(await wait(HEAT_TIMEOUT_MS, hot))) throw new Stop('failed', 'Heating timed out');
    // The surge of heating is over: the power slot goes back (6.4).
    release();

    deps.onPhase('soaking');
    await wait(settings.soakMin * 60_000);
    /** A restart between two looks leaves no trace but cold heaters and loose motors. */
    const held = async () => {
      await reachable();
      const why = restarted(deps.state(), false);
      if (why !== null) throw new Stop('interrupted', why);
    };
    await held();

    // Homing again now that the bed and the head are at the measuring temperature, even on a homed
    // printer. Firmware that re-checks Z against its homing reference after the mesh would otherwise
    // compare it with one taken on a cooler bed and report lost steps. The early homing stays: the
    // park over the bed centre needs it.
    deps.onPhase('homing');
    await send({ kind: 'home', always: true });

    deps.onPhase('measuring');
    await held();
    probeSent = true;
    await send({ kind: 'probe', lines: settings.command });
    const mesh = await deps.adapter.bedMesh();
    if (mesh === null || mesh.matrix.length === 0) {
      throw new Stop('failed', 'The printer reported no mesh');
    }
    measured = { matrix: mesh.matrix, min: mesh.min, max: mesh.max };
    outcome = { outcome: 'done' };
  } catch (error) {
    outcome = error instanceof Stop ? error : new Stop('failed', messageOf(error));
  }
  release();

  // Putting the printer back: nothing once a print runs, nor while the printer is out of reach.
  let offOwed: string[] = [];
  /** Why the farm's mesh profile stayed on the printer; recorded with the measurement. */
  let notRestored: string | null = null;
  const busy = outcome instanceof Stop && outcome.busy;
  if (!busy) {
    const online = () => deps.state().snapshot.connection === 'online';
    /** Sends a step that puts the printer back; answers why it did not go, or null when it did. */
    const after = async (step: BedStep): Promise<string | null> => {
      const job = deps.state().snapshot.job.state;
      if (job === 'printing' || job === 'paused') return 'a print started';
      if (!online()) return 'the printer is out of reach';
      try {
        await deps.adapter.runBedStep(step);
        return null;
      } catch (error) {
        return messageOf(error);
      }
    };
    if (probeSent) {
      deps.onPhase('restoring');
      const why = await after({ kind: 'restore', profile: profileBefore });
      if (why !== null) {
        notRestored = `The mesh could not be put back, the measured mesh stays active: ${why}`;
      }
    }
    if (outcome.outcome === 'done') deps.onPhase('finishing');
    const off = request.handOver === true && outcome.outcome === 'done' ? [] : turnedOn;
    if (turnedOn.length > 0 || outcome.outcome === 'done') {
      if ((await after({ kind: 'off', heaterIds: off })) !== null) {
        offOwed = online() ? [] : off;
      }
    }
  }

  const deviation = measured === null ? null : deviationMm(measured.matrix);
  return {
    measurement: {
      kind: 'controlled',
      outcome: outcome.outcome,
      trigger: request.trigger,
      startedAt,
      durationS: Math.round((deps.clock.now().getTime() - startedAt.getTime()) / 1000),
      bedTemperatureC: request.bedTemperatureC,
      nozzleTemperatureC: nozzleC,
      matrix: measured?.matrix ?? null,
      min: measured?.min ?? null,
      max: measured?.max ?? null,
      deviationMm: deviation,
      limitMm: outcome.outcome === 'done' ? settings.limits.controlledMm : null,
      // A mesh left behind is told even after a good measurement: the next print may use it.
      error:
        [outcome instanceof Stop ? outcome.message : null, notRestored]
          .filter((text) => text !== null)
          .join('. ') || null,
    },
    offOwed,
  };
}
