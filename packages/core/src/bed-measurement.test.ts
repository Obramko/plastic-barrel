import { describe, expect, it } from 'vitest';
import type { BedStep } from './adapter.ts';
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
    failProbe?: string;
    coldBed?: boolean;
    onStep?: (step: BedStep, printer: { job: JobState; online: boolean }) => void;
    power?: Promise<void>;
  } = {},
) {
  const steps: BedStep[] = [];
  const phases: BedRunPhase[] = [];
  const heaters: HeaterReading[] = [
    { id: 'heater_bed', kind: 'bed', temperature: 21, target: 0, power: 0, maxPower: 1 },
    { id: 'extruder', kind: 'extruder', temperature: 21, target: 0, power: 0, maxPower: 1 },
  ];
  const printer = { job: 'standby' as JobState, online: true };
  let nowMs = Date.UTC(2026, 10, 27, 22, 0);
  let released = 0;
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
          savedProfiles: {},
        };
      },
    },
    state: () => ({
      snapshot: {
        connection: printer.online ? 'online' : 'unreachable',
        klippy: 'ready',
        job: { state: printer.job },
        heaters,
      } as unknown as PrinterSnapshot,
      runtime: { mode: 'auto', needsCheck: null, plateCleared: true } as PrinterRuntime,
    }),
    guard: () => ({ ok: true }),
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
  it('homes, heats, parks, soaks, probes, puts the mesh back and switches off', async () => {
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
      { kind: 'probe', lines: SETTINGS.command },
      { kind: 'restore', profile: 'default' },
      { kind: 'off', heaterIds: ['heater_bed'] },
    ]);
    expect(phases).toEqual([
      'waiting_for_power',
      'homing',
      'heating',
      'soaking',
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
});
