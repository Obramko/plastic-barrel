import { describe, expect, it } from 'vitest';
import type { BedStep } from './adapter.ts';
import { manualGuard } from './bed-guard.ts';
import type { BedLevelSettings } from './bed-level-settings.ts';
import { type BedRunDeps, type BedRunPhase, runBedMeasurement } from './bed-measurement.ts';
import type { PowerClaim } from './power-budget.ts';
import type { HeaterReading, JobState, PrinterRuntime, PrinterSnapshot } from './printer.ts';

const MESH = [
  [0.1, 0.3],
  [0.05, -0.12],
];

const SETTINGS: BedLevelSettings = {
  checkOn: true,
  autoOn: false,
  limits: { controlledMm: 0.5, quickMm: 1 },
  intervalDays: 7,
  forceDays: null,
  tempC: null,
  noPlateTempC: 60,
  soakHeightMm: 10,
  soakMin: 20,
  nozzleTempC: null,
  command: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel'],
};

/**
 * A printer named Mittens that heats at once: a heater reaches its target the moment the runner
 * sets it, unless `coldBed` keeps the bed cold.
 */
function mittens(
  options: {
    profile?: string | null;
    /** The mesh profiles the printer has saved; `default` unless given. */
    saved?: string[];
    failProbe?: string;
    failRestore?: string;
    coldBed?: boolean;
    onStep?: (step: BedStep, printer: { job: JobState; online: boolean }) => void;
    power?: Promise<void>;
    /**
     * The link drops `atMs` after the run starts and comes back `forMs` later (never without it);
     * with `restart`, Klipper restarted meanwhile: heaters off, motors off.
     */
    blip?: { atMs: number; forMs?: number; restart?: boolean };
  } = {},
) {
  const steps: BedStep[] = [];
  const phases: BedRunPhase[] = [];
  const heaters: HeaterReading[] = [
    { id: 'heater_bed', kind: 'bed', temperature: 21, target: 0, power: 0, maxPower: 1 },
    { id: 'extruder', kind: 'extruder', temperature: 21, target: 0, power: 0, maxPower: 1 },
  ];
  const printer = { job: 'standby' as JobState, online: true };
  const startMs = Date.UTC(2026, 10, 27, 22, 0);
  let nowMs = startMs;
  let released = 0;
  let steppers = true;
  let restarted = false;
  /** Whether the link is down now, by the blip; a restart takes effect as the link drops. */
  const lost = () => {
    const { blip } = options;
    if (blip === undefined) return false;
    const since = nowMs - startMs - blip.atMs;
    const down = since >= 0 && (blip.forMs === undefined || since < blip.forMs);
    if (down && blip.restart === true && !restarted) {
      restarted = true;
      steppers = false;
      for (const heater of heaters) heater.target = 0;
    }
    return down;
  };
  const claim: PowerClaim = {
    printerId: 'mittens',
    purpose: 'bed_measurement',
    sourceId: null,
    cost: 1,
    from: new Date(nowMs),
    release: () => {
      released += 1;
    },
    handOverToPreheat: () => {},
  };
  const deps: BedRunDeps = {
    printerId: 'mittens',
    adapter: {
      async runBedStep(step) {
        if (lost()) throw new Error('Not connected');
        steps.push(step);
        options.onStep?.(step, printer);
        if (step.kind === 'heat') {
          for (const { id, targetC } of step.heaters) {
            const heater = heaters.find((one) => one.id === id);
            if (heater === undefined) continue;
            heater.target = targetC;
            if (!(options.coldBed === true && id === 'heater_bed')) heater.temperature = targetC;
          }
        }
        if (step.kind === 'restore' && options.failRestore !== undefined) {
          throw new Error(options.failRestore);
        }
        if (step.kind === 'probe' && options.failProbe !== undefined) {
          throw new Error(options.failProbe);
        }
      },
      async bedMesh() {
        const probed = steps.some((step) => step.kind === 'probe');
        return {
          matrix: probed ? MESH : [],
          min: probed ? [10, 10] : null,
          max: probed ? [210, 210] : null,
          profileName: probed ? 'plastic_barrel' : (options.profile ?? null),
          savedProfiles: Object.fromEntries(
            (options.saved ?? ['default']).map((name) => [name, MESH]),
          ),
        };
      },
    },
    state: () => {
      const online = printer.online && !lost();
      return {
        snapshot: {
          connection: online ? 'online' : 'unreachable',
          klippy: online ? 'ready' : null,
          job: { state: printer.job },
          heaters,
          steppersEnabled: steppers,
        } as unknown as PrinterSnapshot,
        runtime: { mode: 'auto', needsCheck: null, plateCleared: true } as PrinterRuntime,
      };
    },
    guard: (state) => manualGuard(state, 'Mittens'),
    power: {
      async acquire() {
        await options.power;
        return claim;
      },
    },
    clock: { now: () => new Date(nowMs) },
    sleep: async (ms, signal) => {
      if (signal.aborted) throw signal.reason;
      nowMs += ms;
    },
    onPhase: (phase) => phases.push(phase),
  };
  return { deps, steps, phases, printer, released: () => released };
}

const REQUEST = {
  trigger: 'manual' as const,
  settings: SETTINGS,
  bedTemperatureC: 60,
  centre: { x: 110, y: 110 },
};

describe('a controlled bed measurement', () => {
  it('homes, heats, parks, soaks, homes again, probes, puts the mesh back and switches off', async () => {
    const { deps, steps, phases, released } = mittens({ profile: 'default' });
    const { measurement, offOwed } = await runBedMeasurement(
      REQUEST,
      deps,
      new AbortController().signal,
    );
    expect(steps).toEqual([
      { kind: 'home' },
      { kind: 'heat', heaters: [{ id: 'heater_bed', targetC: 60 }] },
      { kind: 'park', x: 110, y: 110, z: 10 },
      // Homing again at the measuring temperature: a printer that checks Z against its homing
      // reference after the mesh would otherwise compare it with one taken on a cooler bed.
      { kind: 'home', always: true },
      { kind: 'probe', lines: SETTINGS.command },
      { kind: 'restore', profile: 'default' },
      { kind: 'off', heaterIds: ['heater_bed'] },
    ]);
    expect(phases).toEqual([
      'waiting_for_power',
      'homing',
      'heating',
      'soaking',
      'homing',
      'measuring',
      'restoring',
      'finishing',
    ]);
    expect(measurement).toMatchObject({
      kind: 'controlled',
      outcome: 'done',
      trigger: 'manual',
      bedTemperatureC: 60,
      nozzleTemperatureC: null,
      matrix: MESH,
      deviationMm: 0.42,
      limitMm: 0.5,
      error: null,
    });
    // The soak of 20 minutes is the run's only wait here.
    expect(measurement.durationS).toBe(20 * 60);
    expect(offOwed).toEqual([]);
    expect(released()).toBe(1);
  });

  it('homes again after the soak even when the printer is homed, right before the probe', async () => {
    // Mittens stays homed through the run: the late homing must not be skipped for that.
    const { deps, steps } = mittens();
    await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    const late = steps.findIndex((step) => step.kind === 'home' && step.always === true);
    expect(late).toBeGreaterThan(steps.findIndex((step) => step.kind === 'park'));
    expect(steps[late + 1]?.kind).toBe('probe');
  });

  it('ends interrupted without probing on a cancel during the late homing', async () => {
    const cancel = new AbortController();
    const { deps, steps, released } = mittens({
      profile: 'default',
      onStep: (step) => {
        if (step.kind === 'home' && step.always === true) cancel.abort(new Error('Cancelled'));
      },
    });
    const { measurement, offOwed } = await runBedMeasurement(REQUEST, deps, cancel.signal);
    expect(measurement).toMatchObject({ outcome: 'interrupted', error: 'Cancelled', matrix: null });
    // Nothing was probed, so no mesh to put back: only the heat goes off.
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'home', 'off']);
    expect(offOwed).toEqual([]);
    expect(released()).toBe(1);
  });

  it('sends nothing more when a print starts during the late homing', async () => {
    const { deps, steps } = mittens({
      onStep: (step, state) => {
        if (step.kind === 'home' && step.always === true) state.job = 'printing';
      },
    });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement.outcome).toBe('interrupted');
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'home']);
  });

  it('records a failed late homing with the printer’s words and switches off', async () => {
    const { deps, steps } = mittens({
      onStep: (step) => {
        if (step.kind === 'home' && step.always === true)
          throw new Error('No trigger on z after full movement');
      },
    });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement).toMatchObject({
      outcome: 'failed',
      error: 'No trigger on z after full movement',
    });
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'home', 'off']);
  });

  it('heats the nozzle too when the setting asks, and clears the mesh when none was active', async () => {
    const { deps, steps } = mittens();
    const settings = { ...SETTINGS, nozzleTempC: 150 };
    const { measurement } = await runBedMeasurement(
      { ...REQUEST, settings },
      deps,
      new AbortController().signal,
    );
    expect(steps[1]).toEqual({
      kind: 'heat',
      heaters: [
        { id: 'heater_bed', targetC: 60 },
        { id: 'extruder', targetC: 150 },
      ],
    });
    expect(steps).toContainEqual({ kind: 'restore', profile: null });
    expect(steps.at(-1)).toEqual({ kind: 'off', heaterIds: ['heater_bed', 'extruder'] });
    expect(measurement.nozzleTemperatureC).toBe(150);
  });

  it('clears the mesh after a print’s adaptive mesh, which no saved profile holds', async () => {
    const { deps, steps } = mittens({ profile: 'adaptive-0001' });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement.outcome).toBe('done');
    expect(steps).toContainEqual({ kind: 'restore', profile: null });
  });

  it('records a mesh it could not put back, the measurement still done', async () => {
    const { deps, steps } = mittens({
      profile: 'default',
      failRestore: 'The printer holds no mesh profile default',
    });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement).toMatchObject({
      outcome: 'done',
      deviationMm: 0.42,
      error:
        'The mesh could not be put back, the measured mesh stays active: The printer holds no mesh profile default',
    });
    expect(steps.at(-1)).toEqual({ kind: 'off', heaterIds: ['heater_bed'] });
  });

  it('records a failed probe with the printer’s words and still puts the printer back', async () => {
    const { deps, steps, released } = mittens({ failProbe: 'Probe triggered prior to movement' });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement).toMatchObject({
      outcome: 'failed',
      error: 'Probe triggered prior to movement',
      matrix: null,
      deviationMm: null,
    });
    expect(steps.slice(-2)).toEqual([
      { kind: 'restore', profile: null },
      { kind: 'off', heaterIds: ['heater_bed'] },
    ]);
    expect(released()).toBe(1);
  });

  it('sends nothing more once a print starts from the printer’s screen', async () => {
    const { deps, steps, printer } = mittens({
      onStep: (step, state) => {
        if (step.kind === 'park') state.job = 'printing';
      },
    });
    const { measurement, offOwed } = await runBedMeasurement(
      REQUEST,
      deps,
      new AbortController().signal,
    );
    expect(printer.job).toBe('printing');
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
    expect(measurement.outcome).toBe('interrupted');
    expect(offOwed).toEqual([]);
  });

  it('switches off once and ends interrupted when the guard fails', async () => {
    const { deps, steps } = mittens();
    let calls = 0;
    deps.guard = () => {
      calls += 1;
      return calls > 3 ? { ok: false, reason: 'Mittens went to manual' } : { ok: true };
    };
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement).toMatchObject({ outcome: 'interrupted', error: 'Mittens went to manual' });
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'off']);
  });

  it('ends interrupted on a cancel during the soak, switching off', async () => {
    const { deps, steps } = mittens();
    const cancel = new AbortController();
    const sleep = deps.sleep;
    deps.sleep = async (ms, signal) => {
      cancel.abort(new Error('cancelled'));
      return sleep(ms, signal);
    };
    const { measurement } = await runBedMeasurement(REQUEST, deps, cancel.signal);
    expect(measurement.outcome).toBe('interrupted');
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'off']);
  });

  it('fails when the bed never reaches its temperature in 30 minutes', async () => {
    const { deps, steps } = mittens({ coldBed: true });
    const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
    expect(measurement).toMatchObject({ outcome: 'failed', error: 'Heating timed out' });
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'off']);
  });

  it('owes the switch-off when the connection is lost', async () => {
    const { deps } = mittens({
      onStep: (step, state) => {
        if (step.kind === 'park') {
          state.online = false;
          throw new Error('Not connected');
        }
      },
    });
    const { measurement, offOwed } = await runBedMeasurement(
      REQUEST,
      deps,
      new AbortController().signal,
    );
    expect(measurement.outcome).toBe('interrupted');
    expect(offOwed).toEqual(['heater_bed']);
  });

  it('keeps the heat on for the plate that follows when asked to hand over', async () => {
    const { deps, steps } = mittens();
    await runBedMeasurement({ ...REQUEST, handOver: true }, deps, new AbortController().signal);
    expect(steps.at(-1)).toEqual({ kind: 'off', heaterIds: [] });
  });

  it('waits for power before it sends anything', async () => {
    let grant: () => void = () => {};
    const power = new Promise<void>((resolve) => {
      grant = resolve;
    });
    const { deps, steps, phases } = mittens({ power });
    const run = runBedMeasurement(REQUEST, deps, new AbortController().signal);
    await Promise.resolve();
    expect(phases).toEqual(['waiting_for_power']);
    expect(steps).toEqual([]);
    grant();
    expect((await run).measurement.outcome).toBe('done');
  });

  describe('when the link to the printer drops', () => {
    /** Five minutes into the soak: the runner sends nothing in between, so it only waits. */
    const SOAKING = 5 * 60_000;

    it('waits out a 4-second blip during the soak and finishes, the soak counted', async () => {
      const { deps, steps } = mittens({ blip: { atMs: SOAKING, forMs: 4_000 } });
      const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
      expect(measurement).toMatchObject({ outcome: 'done', error: null });
      expect(steps.map((step) => step.kind)).toEqual([
        'home',
        'heat',
        'park',
        'home',
        'probe',
        'restore',
        'off',
      ]);
      // The soak goes on through the blip: it ends after its 20 minutes, not 20 more.
      expect(measurement.durationS).toBe(20 * 60);
    });

    it('waits out Klipper being not ready for a moment, as after a reconnect', async () => {
      const { deps } = mittens();
      const state = deps.state;
      let calls = 0;
      deps.state = () => {
        calls += 1;
        const now = state();
        return calls === 20 ? { ...now, snapshot: { ...now.snapshot, klippy: 'startup' } } : now;
      };
      const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
      expect(measurement.outcome).toBe('done');
    });

    it('stops after the grace period, with the reason and how long it waited', async () => {
      const { deps, steps } = mittens({ blip: { atMs: SOAKING, forMs: 5 * 60_000 } });
      const { measurement, offOwed } = await runBedMeasurement(
        REQUEST,
        deps,
        new AbortController().signal,
      );
      expect(measurement).toMatchObject({
        outcome: 'interrupted',
        error: 'Mittens is offline; the farm waited 90 s for it to come back',
      });
      expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
      // Out of reach, the heat goes off once the printer is back (bed level 5.8).
      expect(offOwed).toEqual(['heater_bed']);
    });

    it('stops without probing when Klipper restarted while the link was down', async () => {
      const { deps, steps } = mittens({ blip: { atMs: SOAKING, forMs: 20_000, restart: true } });
      const { measurement, offOwed } = await runBedMeasurement(
        REQUEST,
        deps,
        new AbortController().signal,
      );
      expect(measurement).toMatchObject({
        outcome: 'interrupted',
        error: 'Klipper restarted while the link was down: the heaters and the motors are off',
      });
      expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'off']);
      expect(offOwed).toEqual([]);
    });

    it('does not probe when the heat went off between two looks, naming both causes', async () => {
      const { deps, steps } = mittens();
      const sleep = deps.sleep;
      let slept = 0;
      deps.sleep = async (ms, signal) => {
        slept += ms;
        // A restart quicker than the runner's look: only the cold heater tells.
        if (slept === SOAKING) {
          for (const heater of deps.state().snapshot.heaters) heater.target = 0;
        }
        return sleep(ms, signal);
      };
      const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
      expect(measurement).toMatchObject({
        outcome: 'interrupted',
        error:
          'The heaters went off before the probe: Klipper restarted or its idle timeout ran out',
      });
      expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park', 'off']);
    });

    it('sends a step again once the link is back when it failed while the link was down', async () => {
      const { deps, steps } = mittens({ blip: { atMs: 0, forMs: 10_000 } });
      const { measurement } = await runBedMeasurement(REQUEST, deps, new AbortController().signal);
      expect(measurement.outcome).toBe('done');
      expect(steps.map((step) => step.kind)).toEqual([
        'home',
        'heat',
        'park',
        'home',
        'probe',
        'restore',
        'off',
      ]);
    });

    it('stops when a step fails and the link stays down past the grace period', async () => {
      const { deps, steps } = mittens({
        onStep: (step, state) => {
          if (step.kind === 'park') {
            state.online = false;
            throw new Error('Not connected');
          }
        },
      });
      const { measurement, offOwed } = await runBedMeasurement(
        REQUEST,
        deps,
        new AbortController().signal,
      );
      expect(measurement).toMatchObject({
        outcome: 'interrupted',
        error: 'Mittens is offline; the farm waited 90 s for it to come back',
      });
      expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
      expect(offOwed).toEqual(['heater_bed']);
    });

    it('stops at once on a cancel while it waits for the link', async () => {
      const { deps, steps } = mittens({ blip: { atMs: SOAKING } });
      const cancel = new AbortController();
      const sleep = deps.sleep;
      let slept = 0;
      deps.sleep = async (ms, signal) => {
        slept += ms;
        if (slept > SOAKING + 10_000) cancel.abort(new Error('Cancelled'));
        return sleep(ms, signal);
      };
      const { measurement } = await runBedMeasurement(REQUEST, deps, cancel.signal);
      expect(measurement).toMatchObject({ outcome: 'interrupted', error: 'Cancelled' });
      expect(measurement.durationS).toBeLessThan(SOAKING / 1000 + 30);
      expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
    });
  });
});
