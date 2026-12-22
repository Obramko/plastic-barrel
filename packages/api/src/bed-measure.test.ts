import {
  type BedLevelSettings,
  type BedMeasurement,
  type BedRunView,
  type BedStep,
  createFarmHooks,
  measurementNeedAt,
  type PowerClaim,
  type PrinterView,
} from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { BedMeasurementRefused, BedMeasureRuns } from './bed-measure.ts';

const SETTINGS: BedLevelSettings = {
  checkOn: true,
  autoOn: false,
  limits: { controlledMm: 0.5, quickMm: 1 },
  intervalDays: 7,
  forceDays: null,
  tempC: null,
  noPlateTempC: 60,
  soakHeightMm: 10,
  soakMin: 0,
  nozzleTempC: null,
  command: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel'],
};

function mittens(change: Partial<PrinterView> = {}): PrinterView {
  return {
    id: 'mittens',
    name: 'Mittens',
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: {
      connection: 'online',
      klippy: 'ready',
      job: { state: 'standby' },
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 60, target: 0, power: 0, maxPower: 1 },
      ],
      axisLimits: { minX: 0, minY: 0, maxX: 220, maxY: 200 },
    },
    bedLevel: {
      enabled: true,
      availability: 'available',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
    },
    ...change,
  } as unknown as PrinterView;
}

function world(
  view: PrinterView = mittens(),
  options: {
    writes?: boolean;
    failAt?: BedStep['kind'];
    /** The printer refuses the step and stays online, as a probe that triggers early. */
    refuseAt?: BedStep['kind'];
    settings?: Partial<BedLevelSettings>;
    lastDone?: Date | null;
    blocked?: boolean;
    /** The link drops `atMs` after the start and comes back `forMs` later. */
    blip?: { atMs: number; forMs: number };
  } = {},
) {
  const startMs = Date.parse('2026-11-27T22:00:00Z');
  let nowMs = startMs;
  /** The printer as the farm sees it now, without its link during the blip. */
  const seen = (view: PrinterView): PrinterView => {
    const since = nowMs - startMs - (options.blip?.atMs ?? 0);
    if (options.blip === undefined || since < 0 || since >= options.blip.forMs) return view;
    return { ...view, snapshot: { ...view.snapshot, connection: 'unreachable', klippy: null } };
  };
  const latches: string[] = [];
  const hooks = createFarmHooks();
  const steps: BedStep[] = [];
  const runs: Array<BedRunView | null> = [];
  const recorded: Array<Omit<BedMeasurement, 'id' | 'printerId'>> = [];
  const heat: Array<{ printer: string; writes: unknown; purpose: string; by: unknown }> = [];
  let current = view;
  /** The printer takes the targets a step sets, as a real one reports them. */
  const setTargets = (step: BedStep) => {
    const target = (id: string) =>
      step.kind === 'heat'
        ? step.heaters.find((one) => one.id === id)?.targetC
        : step.kind === 'off' && step.heaterIds.includes(id)
          ? 0
          : undefined;
    const heaters = current.snapshot.heaters.map((heater) => ({
      ...heater,
      target: target(heater.id) ?? heater.target,
    }));
    current = { ...current, snapshot: { ...current.snapshot, heaters } };
  };
  const claim = { release: () => {}, handOverToPreheat: () => {} } as PowerClaim;
  const service = new BedMeasureRuns({
    farm: {
      view: (id) => (id === 'mittens' ? seen(current) : null),
      adapter: () => ({
        runBedStep: async (step: BedStep) => {
          steps.push(step);
          setTargets(step);
          if (step.kind === options.refuseAt) throw new Error('Probe triggered prior to movement');
          if (step.kind === options.failAt) {
            current = { ...current, snapshot: { ...current.snapshot, connection: 'unreachable' } };
            throw new Error('Not connected');
          }
        },
        bedMesh: async () => ({
          matrix: [
            [0, 0.2],
            [0.1, 0.3],
          ],
          min: null,
          max: null,
          profileName: null,
          savedProfiles: {},
        }),
      }),
      noteBedRun: async (_id, running) => {
        runs.push(running);
        current = { ...current, bedLevel: { ...current.bedLevel, running } };
      },
      recordBedMeasurement: async (_id, measurement) => {
        recorded.push(measurement);
      },
      latchNeedsCheck: async (_id, reason) => {
        latches.push(reason);
        return current;
      },
    },
    settings: () => ({ ...SETTINGS, ...options.settings }),
    bedMeasurements: {
      latestMeshes: async () => ({
        quick: null,
        controlled:
          options.lastDone == null
            ? null
            : ({
                startedAt: options.lastDone,
                matrix: [
                  [0, 0.1, 0.2],
                  [0, 0.1, 0.2],
                ],
              } as BedMeasurement),
      }),
      recentDurationsS: async () => [],
    },
    blocks: {
      featureOn: () => true,
      schedule: {
        at: () => ({
          measurementsAllowed: options.blocked !== true,
          preheatAllowed: true,
          blocking:
            options.blocked === true ? [{ id: 'b1', note: 'neighbours sleep', endsAt: null }] : [],
        }),
      } as never,
    },
    printStarts: {
      conflict: () => null,
      withLock: (_id, work) => work({ halt: new AbortController().signal, waiting: () => {} }),
    },
    power: { acquire: async () => claim },
    clock: { now: () => new Date(nowMs) },
    sleep: async (ms) => {
      nowMs += ms;
    },
    onHookError: () => {},
    hooks,
    heat: {
      wrote: async (before, writes, purpose, by) => {
        heat.push({ printer: before.id, writes, purpose, by });
      },
    },
  });
  const update = (change: (view: PrinterView) => PrinterView) => {
    current = change(current);
    return hooks.printerUpdated.promise(current);
  };
  return { service, steps, runs, recorded, update, latches, heat };
}

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof BedMeasurementRefused ? error.reason : `other: ${String(error)}`;
  }
}

describe('a manual bed measurement', () => {
  it('starts on an idle, cleared printer, shows its phases and stores the result', async () => {
    const { service, steps, runs, recorded } = world();
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(steps.map((step) => step.kind)).toEqual([
      'home',
      'heat',
      'park',
      'home',
      'probe',
      'restore',
      'off',
    ]);
    expect(steps[2]).toEqual({ kind: 'park', x: 110, y: 100, z: 10 });
    expect(runs.at(0)).toMatchObject({ trigger: 'manual', phase: 'waiting_for_power' });
    expect(runs.at(-1)).toBeNull();
    expect(recorded).toMatchObject([
      { kind: 'controlled', outcome: 'done', trigger: 'manual', bedTemperatureC: 60 },
    ]);
  });

  it.each([
    ['printer_not_found', 'whiskers', mittens()],
    [
      'unavailable',
      'mittens',
      mittens({ bedLevel: { ...mittens().bedLevel, availability: 'no_probe' } }),
    ],
    ['unavailable', 'mittens', mittens({ bedLevel: { ...mittens().bedLevel, enabled: false } })],
    ['not_ready', 'mittens', mittens({ state: 'offline' })],
    ['not_ready', 'mittens', mittens({ state: 'printing' })],
    ['awaiting_clear', 'mittens', mittens({ state: 'awaiting_clear' })],
    ['out_of_service_unconfirmed', 'mittens', mittens({ mode: 'out_of_service' })],
    [
      'running',
      'mittens',
      mittens({
        bedLevel: {
          ...mittens().bedLevel,
          running: { trigger: 'manual', phase: 'soaking', startedAt: new Date() },
        },
      }),
    ],
  ] as const)('refuses with %s and sends nothing', async (reason, id, view) => {
    const { service, steps } = world(view);
    expect(await refusal(service.start(id, { confirmOutOfService: false }))).toBe(reason);
    expect(steps).toEqual([]);
  });

  it('measures a printer out of service once the person confirms, and in manual mode', async () => {
    const out = world(mittens({ mode: 'out_of_service' }));
    await out.service.start('mittens', { confirmOutOfService: true });
    await out.service.whenIdle();
    expect(out.recorded).toHaveLength(1);
    const manual = world(mittens({ mode: 'manual', needsCheck: { reason: 'print_failed' } }));
    await manual.service.start('mittens', { confirmOutOfService: false });
    await manual.service.whenIdle();
    expect(manual.recorded).toHaveLength(1);
  });

  it('ends interrupted when the person cancels', async () => {
    const { service, recorded } = world();
    await service.start('mittens', { confirmOutOfService: false });
    service.cancel('mittens');
    await service.whenIdle();
    expect(recorded).toMatchObject([{ outcome: 'interrupted' }]);
  });

  it('finishes through a 4-second blip in the soak and records it as done', async () => {
    const { service, steps, recorded } = world(mittens(), {
      settings: { soakMin: 20 },
      blip: { atMs: 5 * 60_000, forMs: 4_000 },
    });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(recorded).toMatchObject([{ outcome: 'done', error: null, durationS: 20 * 60 }]);
    expect(steps.map((step) => step.kind)).toContain('probe');
  });

  it('records why a run stopped when the printer stayed offline past the grace period', async () => {
    const { service, steps, recorded } = world(mittens(), {
      settings: { soakMin: 20 },
      blip: { atMs: 5 * 60_000, forMs: 5 * 60_000 },
    });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(recorded).toMatchObject([
      {
        outcome: 'interrupted',
        trigger: 'manual',
        error: 'Mittens is offline; the farm waited 90 s for it to come back',
      },
    ]);
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
  });

  it('switches off the heat it owes once the printer is back, ready and idle', async () => {
    const { service, steps, recorded, update } = world(mittens(), { failAt: 'park' });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(recorded).toMatchObject([{ outcome: 'interrupted' }]);
    expect(steps.map((step) => step.kind)).toEqual(['home', 'heat', 'park']);
    const back = (target: number) => (view: PrinterView) => ({
      ...view,
      snapshot: {
        ...view.snapshot,
        connection: 'online' as const,
        heaters: [{ ...view.snapshot.heaters[0], target } as PrinterView['snapshot']['heaters'][0]],
      },
    });
    await update(back(60));
    expect(steps.at(-1)).toEqual({ kind: 'off', heaterIds: ['heater_bed'] });
    await update(back(60));
    expect(steps.filter((step) => step.kind === 'off')).toHaveLength(1);
  });

  it('writes the heat it sets and takes off to the heater records', async () => {
    const { service, heat } = world();
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(heat).toEqual([
      {
        printer: 'mittens',
        writes: [{ heater: 'heater_bed', targetC: 60 }],
        purpose: 'bed_measurement',
        by: null,
      },
      {
        printer: 'mittens',
        writes: [{ heater: 'heater_bed', targetC: 0 }],
        purpose: 'bed_measurement',
        by: null,
      },
    ]);
  });

  it('records the nozzle it heats too, for a run the farm started by itself', async () => {
    const { service, heat } = world(
      mittens({
        snapshot: {
          ...mittens().snapshot,
          heaters: [
            ...mittens().snapshot.heaters,
            { id: 'extruder', kind: 'extruder', temperature: 25, target: 0, power: 0, maxPower: 1 },
          ],
        } as PrinterView['snapshot'],
      }),
      { settings: { autoOn: true, nozzleTempC: 150 } },
    );
    await service.startAutomatic('mittens', { forced: true, plateBedC: 65 });
    await service.whenIdle();
    expect(heat.map(({ writes }) => writes)).toEqual([
      [
        { heater: 'heater_bed', targetC: 65 },
        { heater: 'extruder', targetC: 150 },
      ],
      [
        { heater: 'heater_bed', targetC: 0 },
        { heater: 'extruder', targetC: 0 },
      ],
    ]);
  });

  it('records a step the printer refused as not sent', async () => {
    const { service, heat } = world(mittens(), { refuseAt: 'heat' });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    expect(heat).toEqual([]);
  });

  it('records the heat it owed once it switches it off', async () => {
    const { service, heat, update } = world(mittens(), { failAt: 'park' });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    await update((view) => ({
      ...view,
      snapshot: {
        ...view.snapshot,
        connection: 'online' as const,
        heaters: [
          { ...view.snapshot.heaters[0], target: 60 } as PrinterView['snapshot']['heaters'][0],
        ],
      },
    }));
    expect(heat.map(({ writes, purpose }) => ({ writes, purpose }))).toEqual([
      { writes: [{ heater: 'heater_bed', targetC: 60 }], purpose: 'bed_measurement' },
      { writes: [{ heater: 'heater_bed', targetC: 0 }], purpose: 'bed_measurement' },
    ]);
  });

  it('leaves heat a person set since alone', async () => {
    const { service, steps, update } = world(mittens(), { failAt: 'park' });
    await service.start('mittens', { confirmOutOfService: false });
    await service.whenIdle();
    await update((view) => ({
      ...view,
      snapshot: {
        ...view.snapshot,
        connection: 'online' as const,
        heaters: [
          { ...view.snapshot.heaters[0], target: 85 } as PrinterView['snapshot']['heaters'][0],
        ],
      },
    }));
    expect(steps.some((step) => step.kind === 'off')).toBe(false);
  });

  it('measures by itself at the next plate’s temperature, as forced when asked', async () => {
    const { service, recorded, steps } = world(mittens(), {
      settings: { autoOn: true, noPlateTempC: 50 },
    });
    await service.startAutomatic('mittens', { forced: true, plateBedC: 60 });
    await service.whenIdle();
    expect(steps[1]).toEqual({ kind: 'heat', heaters: [{ id: 'heater_bed', targetC: 60 }] });
    expect(recorded).toMatchObject([{ trigger: 'forced', outcome: 'done', bedTemperatureC: 60 }]);
  });

  it('measures by itself only in auto with automatic measurement on', async () => {
    const off = world(mittens());
    expect(
      await refusal(off.service.startAutomatic('mittens', { forced: false, plateBedC: null })),
    ).toBe('unavailable');
    const manual = world(mittens({ mode: 'manual' }), { settings: { autoOn: true } });
    expect(
      await refusal(manual.service.startAutomatic('mittens', { forced: false, plateBedC: null })),
    ).toBe('not_ready');
    expect(manual.steps).toEqual([]);
  });

  it('sets a needs-check when a run it started by itself fails, never for a manual one', async () => {
    const auto = world(mittens(), { settings: { autoOn: true }, failAt: 'probe' });
    // The failure here is a lost connection: interrupted, so no latch either.
    await auto.service.startAutomatic('mittens', { forced: false, plateBedC: null });
    await auto.service.whenIdle();
    expect(auto.recorded[0]?.outcome).toBe('interrupted');
    expect(auto.latches).toEqual([]);
    const failed = world(mittens(), { settings: { autoOn: true }, refuseAt: 'probe' });
    await failed.service.startAutomatic('mittens', { forced: false, plateBedC: null });
    await failed.service.whenIdle();
    expect(failed.recorded[0]).toMatchObject({ outcome: 'failed', trigger: 'automatic' });
    expect(failed.latches).toEqual(['bed_measurement_failed']);
    const manual = world(mittens(), { refuseAt: 'probe' });
    await manual.service.start('mittens', { confirmOutOfService: false });
    await manual.service.whenIdle();
    expect(manual.recorded[0]?.outcome).toBe('failed');
    expect(manual.latches).toEqual([]);
  });

  it('treats a blip in an automatic run as a manual one: waits, and no needs-check', async () => {
    const short = world(mittens(), {
      settings: { autoOn: true, soakMin: 20 },
      blip: { atMs: 5 * 60_000, forMs: 4_000 },
    });
    await short.service.startAutomatic('mittens', { forced: false, plateBedC: null });
    await short.service.whenIdle();
    expect(short.recorded).toMatchObject([{ outcome: 'done', trigger: 'automatic' }]);
    const long = world(mittens(), {
      settings: { autoOn: true, soakMin: 20 },
      blip: { atMs: 5 * 60_000, forMs: 5 * 60_000 },
    });
    await long.service.startAutomatic('mittens', { forced: false, plateBedC: null });
    await long.service.whenIdle();
    expect(long.recorded).toMatchObject([
      {
        outcome: 'interrupted',
        error: 'Mittens is offline; the farm waited 90 s for it to come back',
      },
    ]);
    expect(long.latches).toEqual([]);
  });

  it('stops an automatic run under a block that forbids measurements', async () => {
    const { service, recorded, steps } = world(mittens(), {
      settings: { autoOn: true },
      blocked: true,
    });
    await service.startAutomatic('mittens', { forced: false, plateBedC: null });
    await service.whenIdle();
    expect(recorded).toMatchObject([
      { outcome: 'interrupted', error: 'Block “neighbours sleep” forbids measurements on Mittens' },
    ]);
    expect(steps).toEqual([]);
  });

  it('tells the player when measurements fall due, and how long one takes', async () => {
    const now = new Date('2026-11-27T22:00:00Z');
    const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const due = world(mittens(), { settings: { autoOn: true }, lastDone: days(8) });
    const schedule = await due.service.schedule({ id: 'mittens', preheatS: 600 });
    expect(schedule).toEqual(
      expect.objectContaining({ lastDoneAt: days(8), expectedS: 90 + 6 * 5, heatUpS: 600 }),
    );
    expect(schedule === null ? null : measurementNeedAt(schedule, now)).toEqual({
      due: true,
      forced: false,
      expectedS: 90 + 6 * 5,
      heatUpS: 600,
    });
    const fresh = world(mittens(), { settings: { autoOn: true }, lastDone: days(2) });
    const later = await fresh.service.schedule({ id: 'mittens', preheatS: 600 });
    expect(later === null ? 'none' : measurementNeedAt(later, now)).toBeNull();
    const off = world(mittens(), { lastDone: days(8) });
    expect(await off.service.schedule({ id: 'mittens', preheatS: 600 })).toBeNull();
  });

  it('asks before measuring under a block that forbids measurements, naming it', async () => {
    const { service, steps, recorded } = world(mittens(), { blocked: true });
    let refused: BedMeasurementRefused | null = null;
    try {
      await service.start('mittens', { confirmOutOfService: false });
    } catch (error) {
      refused = error as BedMeasurementRefused;
    }
    expect(refused?.reason).toBe('print_block_unconfirmed');
    expect(refused?.blocks).toEqual([{ id: 'b1', note: 'neighbours sleep', endsAt: null }]);
    expect(
      await refusal(
        service.start('mittens', { confirmOutOfService: false, confirmBlockIds: ['b9'] }),
      ),
    ).toBe('print_block_unconfirmed');
    expect(steps).toEqual([]);
    await service.start('mittens', { confirmOutOfService: false, confirmBlockIds: ['b1'] });
    await service.whenIdle();
    // The person decided: the run goes on under the block.
    expect(recorded).toMatchObject([{ outcome: 'done', trigger: 'manual' }]);
  });
});
