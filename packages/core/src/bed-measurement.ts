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

/**
 * Runs one controlled bed measurement (bed level 5.3 to 5.5) and always answers with a record:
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
  const check = () => {
    const state = deps.state();
    const job = state.snapshot.job.state;
    if (job === 'printing' || job === 'paused') {
      throw new Stop('interrupted', 'A print started on the printer', true);
    }
    if (signal.aborted) throw new Stop('interrupted', messageOf(signal.reason ?? 'Cancelled'));
    const verdict = deps.guard(state);
    if (!verdict.ok) throw new Stop('interrupted', verdict.reason);
  };
  const send = async (step: BedStep) => {
    check();
    try {
      await deps.adapter.runBedStep(step);
    } catch (error) {
      if (deps.state().snapshot.connection !== 'online') {
        throw new Stop('interrupted', messageOf(error));
      }
      throw new Stop('failed', messageOf(error));
    }
  };
  /** Waits `ms` in steps, checking the printer between them. */
  const wait = async (ms: number, until?: () => boolean) => {
    for (let left = ms; left > 0; left -= POLL_MS) {
      check();
      if (until?.() === true) return true;
      try {
        await deps.sleep(Math.min(POLL_MS, left), signal);
      } catch {
        check();
      }
    }
    check();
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
    const active = (await deps.adapter.bedMesh())?.profileName ?? null;
    profileBefore = active === '' || active === BED_PROFILE ? null : active;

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

    deps.onPhase('measuring');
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
  const busy = outcome instanceof Stop && outcome.busy;
  if (!busy) {
    const reachable = () => deps.state().snapshot.connection === 'online';
    const after = async (step: BedStep) => {
      const job = deps.state().snapshot.job.state;
      if (job === 'printing' || job === 'paused' || !reachable()) return false;
      try {
        await deps.adapter.runBedStep(step);
        return true;
      } catch {
        return false;
      }
    };
    if (probeSent) {
      deps.onPhase('restoring');
      await after({ kind: 'restore', profile: profileBefore });
    }
    if (outcome.outcome === 'done') deps.onPhase('finishing');
    const off = request.handOver === true && outcome.outcome === 'done' ? [] : turnedOn;
    if (turnedOn.length > 0 || outcome.outcome === 'done') {
      if (!(await after({ kind: 'off', heaterIds: off }))) {
        offOwed = reachable() ? [] : off;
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
      error: outcome instanceof Stop ? outcome.message : null,
    },
    offOwed,
  };
}
