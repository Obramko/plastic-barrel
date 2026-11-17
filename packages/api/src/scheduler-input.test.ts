import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import {
  createGcodeReader,
  type Decision,
  decide,
  FARM_TARGET,
  type PrinterView,
  type PrintRun,
  rectangleBed,
  type SchedulerInput,
  type SchedulerPrinterState,
  type SettingValues,
  uploadAnalysis,
} from '@plastic-barrel/core';
import { LASER_MOUSE_FILAMENTS, laserMouse } from '@plastic-barrel/core/testing';
import { CatalogInputRepository, GCODE_KIND } from '@plastic-barrel/db';
import { seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CatalogInputSource } from './catalog-input.ts';
import { createFarmPower } from './power.ts';
import { PrintBlocks } from './print-blocks.ts';
import {
  type OpenRun,
  type PrinterValues,
  printerOf,
  SchedulerInputs,
  schedulerSettingsOf,
  settingContextOf,
  stateOf,
} from './scheduler-input.ts';
import { SettingsService } from './settings.ts';
import { createTestApp, type TestApp } from './test-app.ts';

const now = new Date('2026-10-31T11:45:00Z');

/** The fields `stateOf` reads; the rest of a view does not matter here. */
function view(
  state: PrinterView['state'],
  job: 'printing' | 'standby',
  mode = 'auto',
  remainingS: number | null = null,
): PrinterView {
  return {
    mode,
    state,
    needsCheck: null,
    remainingS,
    endsAt: new Date('2026-10-31T12:00:00Z'),
    snapshot: { job: { state: job } },
  } as unknown as PrinterView;
}

describe("a printer's scheduler settings", () => {
  const context = {
    printer: 'luna',
    place: 'cat-tree',
    location: 'cattery',
    profile: 'kitten-fine',
  };

  it('takes the defaults when nothing is stored', () => {
    expect(schedulerSettingsOf({}, context)).toEqual({
      preheatS: 600,
      startMeshS: 180,
      settings: {
        swapThresholdS: 7200,
        swapStrategy: 'step_by_step',
        reservationMinSavingS: 900,
        runoutIdleMaxS: 7200,
      },
    });
  });

  it('takes the swap settings from the location, then the place, then the printer', () => {
    const steps = [
      ['swapThresholdMin', 120, [60, 45, 30], (m: number) => m * 60, 'swapThresholdS'],
      ['reservationMinSavingMin', 15, [20, 10, 5], (m: number) => m * 60, 'reservationMinSavingS'],
      [
        'swapStrategy',
        'step_by_step',
        ['priority_only', 'cheapest_saving', 'step_by_step'],
        (v: string) => v,
        'swapStrategy',
      ],
    ] as const;
    for (const [key, farm, [location, place, printer], expected, field] of steps) {
      const values: SettingValues = {
        farm: { [FARM_TARGET]: { [key]: farm } },
        location: { cattery: { [key]: location } },
      };
      const of = () => schedulerSettingsOf(values, context).settings[field];
      expect(of()).toBe((expected as (v: unknown) => unknown)(location));
      values.place = { 'cat-tree': { [key]: place } };
      expect(of()).toBe((expected as (v: unknown) => unknown)(place));
      values.printer = { luna: { [key]: printer } };
      expect(of()).toBe((expected as (v: unknown) => unknown)(printer));
    }
  });

  it('skips the place for a printer without one', () => {
    const { place: _, ...withoutPlace } = context;
    const values: SettingValues = {
      location: { cattery: { swapThresholdMin: 60 } },
      place: { 'cat-tree': { swapThresholdMin: 45 } },
    };
    expect(schedulerSettingsOf(values, withoutPlace).settings.swapThresholdS).toBe(3600);
  });

  it('takes the pre-heat and mesh times from the profile, then the printer, never from a place', () => {
    // A location and a place may not hold these times; they are stored here all the same.
    const values: SettingValues = {
      farm: { [FARM_TARGET]: { preheatMin: 10, startMeshMin: 3 } },
      location: { cattery: { preheatMin: 30, startMeshMin: 20 } },
      place: { 'cat-tree': { preheatMin: 30, startMeshMin: 20 } },
      profile: { 'kitten-fine': { preheatMin: 6, startMeshMin: 2 } },
    };
    expect(schedulerSettingsOf(values, context)).toMatchObject({ preheatS: 360, startMeshS: 120 });
    values.printer = { luna: { preheatMin: 4, startMeshMin: 1 } };
    expect(schedulerSettingsOf(values, context)).toMatchObject({ preheatS: 240, startMeshS: 60 });
  });

  it('builds the context from the view', () => {
    const luna = {
      id: 'luna',
      location: { id: 'cattery' },
      place: { id: 'cat-tree' },
      profileId: 'kitten-fine',
    } as unknown as PrinterView;
    expect(settingContextOf(luna)).toEqual(context);
    const loose = settingContextOf({ ...luna, place: null, profileId: null });
    expect(loose).toEqual({ printer: 'luna', location: 'cattery' });
    expect(Object.keys(loose)).toEqual(['printer', 'location']);
  });
});

describe('the scheduler state of a printer', () => {
  it('a print warming up for its start is busy, not heating by hand', () => {
    for (const mode of ['auto', 'manual']) {
      expect(stateOf(view('heating', 'printing', mode), now)).toMatchObject({
        kind: 'busy',
        paused: false,
      });
    }
    expect(stateOf(view('heating', 'standby'), now)).toEqual({
      kind: 'unavailable',
      reason: 'heating_by_hand',
    });
  });

  it('a start under way is busy, whatever the printer does before the print', () => {
    for (const state of ['heating', 'idle'] as const) {
      expect(stateOf(view(state, 'standby', 'auto', 3600), now)).toMatchObject({
        kind: 'busy',
        endsAt: new Date('2026-10-31T12:00:00Z'),
        paused: false,
      });
    }
  });

  it('a paused print needs a spool only when it paused for a runout or its spool is empty', () => {
    const paused = view('paused', 'standby');
    expect(stateOf(paused, now)).toMatchObject({ kind: 'busy', paused: true, needsSpool: false });
    expect(stateOf({ ...paused, pauseCause: 'runout' }, now)).toMatchObject({ needsSpool: true });
    expect(stateOf({ ...paused, pauseCause: 'jam' }, now)).toMatchObject({ needsSpool: false });
    const empty = {
      id: null,
      filamentId: null,
      material: 'PLA',
      colour: 'black',
      remainingG: 0,
      initialG: 1000,
      source: 'manual' as const,
    };
    expect(stateOf({ ...paused, spool: empty }, now)).toMatchObject({ needsSpool: true });
  });

  it('says since when a plate or a check waits for a person', () => {
    const since = new Date('2026-10-31T11:00:00Z');
    const waiting = { ...view('awaiting_clear', 'standby'), waitingSince: since };
    expect(stateOf(waiting, now)).toEqual({
      kind: 'unavailable',
      reason: 'not_cleared',
      readyAt: since,
    });
    const cooled = new Date('2026-10-31T11:30:00Z');
    expect(stateOf({ ...waiting, coolingUntil: cooled }, now)).toMatchObject({ readyAt: cooled });
    expect(stateOf(view('awaiting_clear', 'standby'), now)).toMatchObject({ readyAt: now });
    const check = { ...view('idle', 'standby'), needsCheck: { reason: 'print_cancelled' } };
    expect(stateOf(check as PrinterView, now)).toEqual({
      kind: 'unavailable',
      reason: 'needs_check',
      readyAt: now,
    });
    const manual = view('awaiting_clear', 'standby', 'manual');
    expect(stateOf(manual, now)).toEqual({ kind: 'unavailable', reason: 'manual', readyAt: now });
    expect(stateOf(view('idle', 'standby', 'manual'), now)).toEqual({
      kind: 'unavailable',
      reason: 'manual',
    });
  });
});

describe('what the engine may do with a printer in each state (I2)', () => {
  const farm = laserMouse();
  const at = farm.now;
  const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
  const values: PrinterValues = {
    preheatS: 600,
    startMeshS: 0,
    settings: {
      swapThresholdS: 7200,
      swapStrategy: 'step_by_step',
      reservationMinSavingS: 900,
      runoutIdleMaxS: Number.POSITIVE_INFINITY,
    },
  };
  /** Luna of the laser mouse farm as the farm shows her: cleared, idle, in auto, a black spool. */
  const luna = (changes: Record<string, unknown> = {}): PrinterView =>
    ({
      id: 'luna',
      name: 'Luna',
      location: { id: 'farm' },
      place: null,
      tags: [],
      profileId: 'cat-0.4',
      power: null,
      coolingS: 0,
      mode: 'auto',
      state: 'idle',
      needsCheck: null,
      remainingS: null,
      endsAt: null,
      waitingSince: null,
      coolingUntil: null,
      pauseCause: null,
      snapshot: { job: { state: 'standby', progress: null } },
      spool: {
        id: 'spool-black',
        filamentId: LASER_MOUSE_FILAMENTS.black,
        material: 'PLA',
        colour: 'black',
        remainingG: 1000,
        initialG: 1000,
        source: 'spoolman',
      },
      ...changes,
    }) as unknown as PrinterView;
  /** The farm with Luna built from `view` and her open run, and what the engine decides for her. */
  const decideFor = (view: PrinterView, open: OpenRun | null = null) => {
    const printer = printerOf(view, { queueIds: ['wands'], values, open }, at);
    const input: SchedulerInput = {
      ...farm,
      printers: farm.printers.map((p) => (p.id === 'luna' ? printer : p)),
    };
    return {
      state: printer.state,
      decisions: decide(input).filter((d: Decision) => d.printerId === 'luna'),
    };
  };
  const neitherStartNorMeasure = (decisions: Decision[]) =>
    expect(decisions.filter((d) => d.kind === 'start' || d.kind === 'measure')).toEqual([]);
  const run = (changes: Partial<PrintRun>): PrintRun =>
    ({
      id: 'run-1',
      printerId: 'luna',
      versionId: null,
      source: 'external',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      reachedAt: {},
      ...changes,
    }) as PrintRun;

  it('a cleared idle printer in auto gets a start', () => {
    const { state, decisions } = decideFor(luna());
    expect(state).toEqual({ kind: 'ready' });
    expect(decisions).toMatchObject([{ kind: 'start' }]);
  });

  const cases: Array<[string, Record<string, unknown>, Partial<SchedulerPrinterState>]> = [
    ['offline', { state: 'offline' }, { kind: 'unavailable', reason: 'offline' }],
    ['manual', { mode: 'manual' }, { kind: 'unavailable', reason: 'manual' }],
    [
      'out of service',
      { mode: 'out_of_service' },
      { kind: 'unavailable', reason: 'out_of_service' },
    ],
    [
      'latched',
      { needsCheck: { reason: 'print_cancelled' } },
      { kind: 'unavailable', reason: 'needs_check' },
    ],
    ['in error', { state: 'error' }, { kind: 'unavailable', reason: 'error' }],
    [
      'not cleared',
      { state: 'awaiting_clear', waitingSince: minutes(-30) },
      { kind: 'unavailable', reason: 'not_cleared', readyAt: minutes(-30) },
    ],
    [
      'cooling',
      { state: 'awaiting_clear', waitingSince: minutes(-5), coolingUntil: minutes(10) },
      { kind: 'unavailable', reason: 'cooling', readyAt: minutes(10) },
    ],
    ['heating by hand', { state: 'heating' }, { kind: 'unavailable', reason: 'heating_by_hand' }],
    [
      'paused',
      { state: 'paused', snapshot: { job: { state: 'paused', progress: 0.4 } } },
      { kind: 'busy', paused: true },
    ],
  ];
  for (const [name, changes, expected] of cases) {
    it(`a printer ${name} gets neither a start nor a measurement`, () => {
      const { state, decisions } = decideFor(luna(changes));
      expect(state).toMatchObject(expected);
      neitherStartNorMeasure(decisions);
    });
  }

  it('a printer measuring its bed gets neither a start nor a measurement', () => {
    // The printer view has no running measurement yet (the bed plan adds it), so the state is
    // set here the way the builder will set it then.
    const printer = printerOf(luna(), { queueIds: ['wands'], values, open: null }, at);
    const measuring = { ...printer, state: { kind: 'measuring' as const, endsAt: minutes(20) } };
    const decisions = decide({
      ...farm,
      printers: farm.printers.map((p) => (p.id === 'luna' ? measuring : p)),
    }).filter((d) => d.printerId === 'luna');
    neitherStartNorMeasure(decisions);
  });

  it('a printer running an external print is busy with no plate and gets neither', () => {
    const printing = luna({
      state: 'printing',
      remainingS: 3600,
      endsAt: minutes(60),
      snapshot: { job: { state: 'printing', progress: 0.5 } },
    });
    const { state, decisions } = decideFor(printing, { run: run({}), version: null });
    expect(state).toEqual({
      kind: 'busy',
      endsAt: minutes(60),
      plateId: null,
      parts: [],
      paused: false,
      needsSpool: false,
    });
    neitherStartNorMeasure(decisions);
  });

  it('a printer whose start is under way is busy with its plate, not ready or reserved', () => {
    const open: OpenRun = {
      run: run({
        source: 'manager',
        versionId: 'mouse-bodies-v1',
        state: 'preheating',
        yields: { 'mouse-body': 4 },
        reachedAt: { preheating: minutes(-4) },
      }),
      version: {
        plateId: 'mouse-bodies',
        durationS: 7200,
        historyS: null,
        filamentG: 60,
        roles: [{ partId: 'mouse-body', roleId: 'body', slot: 0 }],
      },
    };
    // The printer view shows the bed heating; the run says it heats for a plate of the farm.
    const { state, decisions } = decideFor(luna({ state: 'heating' }), open);
    expect(state).toEqual({
      kind: 'busy',
      // Six minutes of heat left, no start mesh, two hours of print.
      endsAt: minutes(6 + 120),
      plateId: 'mouse-bodies',
      parts: ['mouse-body'],
      paused: false,
      needsSpool: false,
    });
    neitherStartNorMeasure(decisions);
  });

  it('a printer whose one-off file uploads is busy until the slicer’s time ends', () => {
    const open: OpenRun = {
      run: run({
        source: 'manager',
        uploadId: 'keychain-cat',
        state: 'uploading',
        reachedAt: { uploading: minutes(-1) },
      }),
      version: null,
      oneOffPrintS: 3600,
    };
    const { state, decisions } = decideFor(luna(), open);
    expect(state).toEqual({
      kind: 'busy',
      // The whole ten-minute heat-up, no start mesh, an hour of print.
      endsAt: minutes(10 + 60),
      plateId: null,
      parts: [],
      paused: false,
      needsSpool: false,
    });
    neitherStartNorMeasure(decisions);
  });
});

/** A `SchedulerInputs` over the test app, with the settings it reads through `settings`. */
async function schedulerInputsOf(
  t: TestApp,
  settings: SettingsService,
  onHookError: (error: unknown, tap: string) => void = (error) => {
    throw error;
  },
): Promise<SchedulerInputs> {
  const onError = (error: unknown) => {
    throw error;
  };
  return new SchedulerInputs({
    onHookError,
    farm: t.farm,
    hooks: t.hooks,
    clock: t.clock,
    settings,
    schedules: t.schedules,
    accounts: t.accounts,
    queues: t.queues,
    catalog: new CatalogInputSource({
      repository: new CatalogInputRepository(t.bookStore.database, t.files),
      spoolman: { filaments: async () => null, spools: async () => null },
      farm: t.farm,
      running: t.runs.toRunningWork(),
    }),
    runs: t.runs,
    uploads: t.uploads,
    powerSources: t.powerSources,
    power: await createFarmPower({
      farm: t.farm,
      sources: t.powerSources,
      hooks: t.hooks,
      clock: t.clock,
      onHookError: onError,
    }),
    blocks: new PrintBlocks({
      repository: t.printBlocks,
      farm: t.farm,
      settings,
      clock: t.clock,
      hooks: t.hooks,
      onError,
    }),
  });
}

describe('the scheduler input', () => {
  let t: TestApp;
  let sim: MoonrakerSim;
  let inputs: SchedulerInputs;

  beforeAll(async () => {
    t = await createTestApp();
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    inputs = await schedulerInputsOf(t, new SettingsService(t.settings, t.clock));
  });

  afterAll(async () => {
    inputs?.close();
    await t?.close();
    await sim?.stop();
  });

  it('scheduler input gives each printer the queues it serves', async () => {
    const mittens = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Mittens',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      })
    ).id;
    const whiskers = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Whiskers',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      })
    ).id;
    await t.farm.reload(mittens);
    await t.farm.reload(whiskers);
    const main = (await t.queues.top()).id;
    const cafe = (await t.queues.create({ name: 'Cat Café', partsOrder: 'part_by_part' })).id;
    await t.queues.setServing(mittens, [main, cafe]);
    await t.queues.setServing(whiskers, [cafe]);

    const built = await inputs.visitInput();
    expect(built.queues).toEqual([
      {
        id: main,
        name: 'Main',
        priority: 1,
        partsOrder: 'balanced_kits',
        printerIds: [mittens],
      },
      {
        id: cafe,
        name: 'Cat Café',
        priority: 2,
        partsOrder: 'part_by_part',
        printerIds: [mittens, whiskers],
      },
    ]);
    const byName = Object.fromEntries(built.printers.map((printer) => [printer.name, printer]));
    expect(byName.Mittens?.queueIds).toEqual([main, cafe]);
    expect(byName.Whiskers?.queueIds).toEqual([cafe]);
  });

  it('follows a queue change without waiting for the stored inputs to age', async () => {
    const before = await inputs.visitInput();
    const cafe = before.queues.find((queue) => queue.name === 'Cat Café');
    const whiskers = before.printers.find((printer) => printer.name === 'Whiskers');
    if (cafe === undefined || whiskers === undefined) throw new Error('Setup is missing');
    await t.queues.setServing(whiskers.id, []);
    await t.hooks.queueChanged.promise({ queueId: cafe.id });
    const after = await inputs.visitInput();
    expect(after.printers.find((printer) => printer.name === 'Whiskers')?.queueIds).toEqual([]);
  });

  it('marks the stretch someone said they have time for free, and leaves the rest busy', async () => {
    const luna = await t.createUser('luna', 'purr-purr-purr', ['operator']);
    const locationId = (await t.locations.list())[0]?.id ?? '';
    const now = t.clock.now().getTime();
    const hour = (n: number) => new Date(now + n * 3_600_000);
    const by = { id: luna.id, name: 'luna' };
    const base = { userId: luna.id, locationId };
    await t.schedules.addChange(
      { ...base, kind: 'coming', from: hour(0), to: hour(4) },
      by,
      hour(0),
    );
    await t.schedules.addChange({ ...base, kind: 'free', from: hour(0), to: hour(2) }, by, hour(0));
    await t.hooks.presenceChanged.promise({ locationId, change: null });
    const built = await inputs.visitInput();
    expect(
      built.presence
        .filter((stretch) => stretch.userId === luna.id)
        .map(({ from, to, free }) => ({ from, to, free: free === true })),
    ).toEqual([
      { from: hour(0), to: hour(2), free: true },
      { from: hour(2), to: hour(4), free: false },
    ]);
    // The visits still see one stretch: the windows are the same.
    expect((await inputs.presenceFor(locationId, hour(0))).windows).toEqual([
      { from: hour(0), to: hour(4) },
    ]);
  });

  it('marks the free hours of the staffed hours free, for nobody in particular', async () => {
    const locationId = (await t.locations.list())[0]?.id ?? '';
    const now = t.clock.now();
    const day = (((now.getUTCDay() + 6) % 7) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7;
    const hour = now.getUTCHours();
    const hhmm = (h: number) => `${String(h).padStart(2, '0')}:00`;
    const at = (h: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h));
    await t.schedules.setLocationHours(
      locationId,
      [{ day, from: hhmm(hour), to: hhmm(hour + 3) }],
      now,
      [],
      [{ days: [day], from: hhmm(hour + 1), to: hhmm(hour + 2) }],
    );
    await t.hooks.presenceChanged.promise({ locationId, change: null });
    const built = await inputs.visitInput();
    expect(
      built.presence
        .filter((stretch) => stretch.userId === null && stretch.to <= at(hour + 3))
        .map(({ from, to, free }) => ({ from, to, free: free === true })),
    ).toEqual([
      { from: at(hour), to: at(hour + 1), free: false },
      { from: at(hour + 1), to: at(hour + 2), free: true },
      { from: at(hour + 2), to: at(hour + 3), free: false },
    ]);
    await t.schedules.setLocationHours(locationId, [], now, [], []);
    await t.hooks.presenceChanged.promise({ locationId, change: null });
  });

  it('carries a flexible end into the presence (shift-end spec 2)', async () => {
    const tabby = await t.createUser('tabby', 'purr-purr-purr', ['operator']);
    const locationId = (await t.locations.list())[0]?.id ?? '';
    // The test clock stands at 03:00 UTC on Monday 26 October 2026, the farm on UTC.
    await t.schedules.setPersonSchedule(
      tabby.id,
      locationId,
      [{ day: 1, from: '01:00', to: '05:00', latest: '09:00' }],
      t.clock.now(),
    );
    await t.hooks.presenceChanged.promise({ locationId, change: null });
    const built = await inputs.visitInput();
    expect(
      built.presence
        .filter((stretch) => stretch.userId === tabby.id)
        .map(({ to, latestEnd }) => ({ to, latestEnd })),
    ).toContainEqual({
      to: new Date('2026-10-26T05:00:00Z'),
      latestEnd: new Date('2026-10-26T09:00:00Z'),
    });
  });

  it('takes a change someone said for another person as that person’s own', async () => {
    const oreo = await t.createUser('oreo', 'purr-purr-purr', ['operator']);
    await t.createUser('boss-cat', 'purr-purr-purr', ['admin']);
    const boss = await t.login('boss-cat', 'purr-purr-purr');
    const locationId = (await t.locations.list())[0]?.id ?? '';
    await t.schedules.setPersonSchedule(
      oreo.id,
      locationId,
      [{ day: 1, from: '01:00', to: '09:00' }],
      t.clock.now(),
    );
    const said = await t.app.inject({
      method: 'POST',
      url: '/api/presence/changes',
      cookies: { pb_session: boss },
      payload: { kind: 'leave_at', locationId, userId: oreo.id, at: '2026-10-26T05:00:00Z' },
    });
    expect(said.statusCode).toBe(201);
    const built = await inputs.visitInput();
    expect(
      built.presence.filter((stretch) => stretch.userId === oreo.id).map(({ to }) => to),
    ).toEqual([new Date('2026-10-26T05:00:00Z')]);
  });

  it('remaining demand counts a running plate and not a reservation (I17)', async () => {
    const seeded = await seedCatalog(t.database.db, t.files);
    const { order } = await t.orders.create(
      {
        name: 'Wand handles',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 8 },
        batchSize: 8,
        parts: [],
      },
      { userId: null },
    );
    const demandOf = (input: SchedulerInput) =>
      input.orders
        .find((candidate) => candidate.id === order.id)
        ?.demand.find((d) => d.partId === seeded.parts.handle)?.count;
    const before = await inputs.snapshot();
    expect(demandOf(before.input)).toBe(8);
    const handles = before.input.plates.find((plate) => plate.id === seeded.plates.handles);
    const mittens = before.input.printers.find((printer) => printer.name === 'Mittens');
    const batch = order.batches[0];
    if (handles === undefined || mittens === undefined || batch === undefined) {
      throw new Error('Setup is missing');
    }
    // Mittens was checked after her first connection; then a dispatch job opened her run: four
    // handles for the order, the bed heating.
    await t.farm.clearNeedsCheck([mittens.id], { userId: null, via: 'web' });
    const run = await t.runs.create({
      printerId: mittens.id,
      printerName: 'Mittens',
      versionId: handles.versionId,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'preheating',
      yields: { [seeded.parts.handle]: 4 },
      allocation: [{ orderId: order.id, batchId: batch.id, partId: seeded.parts.handle, count: 4 }],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });

    const { input, running } = await inputs.snapshot();
    // The run counts once, through the running work; the printer is busy with it, not reserved.
    expect(demandOf(input)).toBe(4);
    expect(input.printers.find((printer) => printer.id === mittens.id)?.state).toMatchObject({
      kind: 'busy',
      plateId: handles.id,
      parts: [seeded.parts.handle],
      paused: false,
    });
    expect(running).toEqual([
      expect.objectContaining({
        printerId: mittens.id,
        runId: run.id,
        plateId: handles.id,
        versionId: handles.versionId,
        yields: { [seeded.parts.handle]: 4 },
        parts: [seeded.parts.handle],
        allocation: [
          { orderId: order.id, batchId: batch.id, partId: seeded.parts.handle, count: 4 },
        ],
      }),
    ]);
  });

  it('a one-off file under way keeps its printer busy until the slicer’s time ends', async () => {
    const before = await inputs.snapshot();
    const whiskers = before.input.printers.find((printer) => printer.name === 'Whiskers');
    if (whiskers === undefined) throw new Error('Setup is missing');
    await t.farm.clearNeedsCheck([whiskers.id], { userId: null, via: 'web' });
    const bytes = readFileSync(
      new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
    );
    const reader = createGcodeReader();
    for (const line of bytes.toString('utf8').split('\n')) reader.line(line);
    const analysis = uploadAnalysis(reader.finish());
    const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
    const upload = await t.uploads.create({
      originalName: 'Keychain cat.gcode',
      source: 'api',
      sentBy: null,
      slicerEndpointId: null,
      sha256: stored.sha256,
      thumbnailSha256: null,
      printRequested: false,
      analysis,
      proposal: { profileId: null, plateId: null, newPlateName: '', objectMap: [], mismatch: null },
      reasons: [],
    });
    await t.uploads.makeOneOff(upload.id, null);
    await t.runs.create({
      printerId: whiskers.id,
      printerName: 'Whiskers',
      versionId: null,
      uploadId: upload.id,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'uploading',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });

    const { input } = await inputs.snapshot();
    const state = input.printers.find((printer) => printer.id === whiskers.id)?.state;
    if (state?.kind !== 'busy') throw new Error(`Whiskers is ${state?.kind}`);
    const printS = analysis.printTimeS ?? 0;
    expect(printS).toBeGreaterThan(0);
    // The heat-up and the start mesh come before the print.
    expect(state.endsAt.getTime()).toBeGreaterThanOrEqual(t.clock.now().getTime() + printS * 1000);
    expect(state.plateId).toBeNull();
  });

  it('a start that still sends its file holds its power slot before it claims it', async () => {
    const location = await t.locations.default();
    const source = await t.powerSources.create({
      locationId: location.id,
      name: 'Scratching post socket',
      capacity: 1,
    });
    const { id } = await t.printers.create({
      adapter: 'moonraker',
      name: 'Socket Simba',
      baseUrl: sim.url,
      apiKey: 'cat-key',
      powerSourceId: source.id,
    });
    await t.farm.reload(id);
    const holdsOf = async () =>
      (await inputs.snapshot()).input.powerHolds.filter((hold) => hold.sourceId === source.id);
    expect(await holdsOf()).toEqual([]);
    // A dispatch job opened Simba's run; it claims the socket only once the file is on the printer.
    await t.runs.create({
      printerId: id,
      printerName: 'Socket Simba',
      versionId: null,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'uploading',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    const now = t.clock.now();
    expect(await holdsOf()).toEqual([
      {
        sourceId: source.id,
        cost: 1,
        from: now,
        // The default pre-heat, ten minutes.
        to: new Date(now.getTime() + 600_000),
      },
    ]);
  });
});

describe('the plates a printer may consider (filterCandidates)', () => {
  let t: TestApp;
  let sim: MoonrakerSim;
  let inputs: SchedulerInputs;
  const errors: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    inputs = await schedulerInputsOf(t, new SettingsService(t.settings, t.clock), (_e, tap) =>
      errors.push(tap),
    );
    await seedCatalog(t.database.db, t.files);
    for (const name of ['Mittens', 'Whiskers']) {
      const { id } = await t.printers.create({
        adapter: 'moonraker',
        name,
        baseUrl: sim.url,
        apiKey: 'cat-key',
      });
      await t.farm.reload(id);
    }
  });

  afterAll(async () => {
    inputs?.close();
    await t?.close();
    await sim?.stop();
  });

  it('allows every plate while nothing taps the hook', async () => {
    expect((await inputs.snapshot()).input.allowed).toBeUndefined();
  });

  it('gives the engine what the taps left, and skips a tap that throws', async () => {
    const before = (await inputs.snapshot()).input;
    const mittens = before.printers.find((printer) => printer.name === 'Mittens');
    const whiskers = before.printers.find((printer) => printer.name === 'Whiskers');
    const [first, ...rest] = before.plates.map((plate) => plate.id);
    if (mittens === undefined || whiskers === undefined || first === undefined) {
      throw new Error('Setup is missing');
    }
    const contexts: unknown[] = [];
    t.hooks.filterCandidates.tap('mittens-skips-one', (plates, { input }) => {
      contexts.push(input.printers.length);
      return { ...plates, [mittens.id]: (plates[mittens.id] ?? []).filter((id) => id !== first) };
    });
    t.hooks.filterCandidates.tap('hairball', () => {
      throw new Error('hairball');
    });

    const { input } = await inputs.snapshot();
    expect(contexts).toEqual([2]);
    expect(input.allowed).toEqual({
      [mittens.id]: rest,
      [whiskers.id]: [first, ...rest],
    });
    expect(errors).toEqual(['hairball']);
    const forMittens = decide(input).find((decision) => decision.printerId === mittens.id);
    if (forMittens?.kind === 'start') expect(forMittens.chosen.plateId).not.toBe(first);
  });
});

describe("the scheduler input with each printer's own settings", () => {
  let t: TestApp;
  let admin: string;
  let placeId: string;
  let cattery: string;
  let modelId: string;
  let profileId: string;
  const ids: Record<'Luna' | 'Mittens' | 'Tiger', string> = { Luna: '', Mittens: '', Tiger: '' };

  beforeAll(async () => {
    t = await createTestApp();
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    admin = await t.login('whiskers', 'purr-purr');
    cattery = (await t.locations.create({ name: 'Cattery', timeZone: null })).id;
    placeId = (
      await t.places.create({
        name: 'Cat tree',
        kind: 'table',
        rows: 1,
        columns: 3,
        locationId: cattery,
      })
    ).id;
    modelId = (
      await t.models.createModel({
        vendor: 'Whiskers Works',
        name: 'Mittens 220',
        bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
      })
    ).id;
    profileId = (await t.models.createProfile({ modelId, name: 'Kitten fine' })).id;
    // Nothing listens on the discard port, so the printers stay offline and no real printer is asked.
    const printer = { adapter: 'moonraker', baseUrl: 'http://127.0.0.1:9', apiKey: null } as const;
    ids.Luna = (
      await t.printers.create({
        ...printer,
        name: 'Luna',
        placement: { placeId, row: 0, column: 0 },
        profileId,
      })
    ).id;
    ids.Mittens = (
      await t.printers.create({
        ...printer,
        name: 'Mittens',
        placement: { placeId, row: 0, column: 1 },
      })
    ).id;
    ids.Tiger = (await t.printers.create({ ...printer, name: 'Tiger' })).id;
    for (const id of Object.values(ids)) await t.farm.reload(id);
  });

  afterAll(async () => {
    await t?.close();
  });

  /** A fresh `SchedulerInputs` and the settings service it listens to. */
  async function fresh() {
    const settings = new SettingsService(t.settings, t.clock);
    return { settings, inputs: await schedulerInputsOf(t, settings) };
  }

  function byName(input: SchedulerInput, name: keyof typeof ids) {
    const found = input.printers.find((printer) => printer.id === ids[name]);
    if (found === undefined) throw new Error(`${name} is not in the input`);
    return found;
  }

  it('gives each printer the values of its own levels', async () => {
    const { settings, inputs } = await fresh();
    await settings.setFarm({ swapThresholdMin: 120 });
    await settings.setOverrides('location', cattery, { swapThresholdMin: 60 });
    await settings.setOverrides('profile', profileId, { preheatMin: 6 });
    await settings.setOverrides('model', modelId, { startMeshMin: 5 });
    await settings.setOverrides('printer', ids.Tiger, { swapStrategy: 'priority_only' });
    // The settings routes refresh the farm after a change on a level; so does the test.
    await t.farm.refreshAll();
    try {
      for (const input of [await inputs.visitInput(), (await inputs.snapshot()).input]) {
        expect(byName(input, 'Luna')).toMatchObject({
          preheatS: 360,
          startMeshS: 300,
          settings: { swapThresholdS: 3600, swapStrategy: 'step_by_step' },
        });
        expect(byName(input, 'Mittens')).toMatchObject({
          preheatS: 600,
          startMeshS: 180,
          settings: { swapThresholdS: 3600, swapStrategy: 'step_by_step' },
        });
        expect(byName(input, 'Tiger')).toMatchObject({
          preheatS: 600,
          startMeshS: 180,
          settings: { swapThresholdS: 7200, swapStrategy: 'priority_only' },
        });
        // The same values as the printer's settings route gives, level by level.
        for (const name of ['Luna', 'Mittens', 'Tiger'] as const) {
          const route = (
            await t.app.inject({
              method: 'GET',
              url: `/api/printers/${ids[name]}/settings`,
              cookies: { pb_session: admin },
            })
          ).json();
          const printer = byName(input, name);
          expect({
            preheatS: printer.preheatS,
            startMeshS: printer.startMeshS,
            swapThresholdS: printer.settings.swapThresholdS,
            swapStrategy: printer.settings.swapStrategy,
            reservationMinSavingS: printer.settings.reservationMinSavingS,
          }).toEqual({
            preheatS: route.preheatMin.value * 60,
            startMeshS: route.startMeshMin.value * 60,
            swapThresholdS: route.swapThresholdMin.value * 60,
            swapStrategy: route.swapStrategy.value,
            reservationMinSavingS: route.reservationMinSavingMin.value * 60,
          });
        }
      }
    } finally {
      await settings.setOverrides('location', cattery, { swapThresholdMin: null });
      await settings.setOverrides('profile', profileId, { preheatMin: null });
      await settings.setOverrides('model', modelId, { startMeshMin: null });
      await settings.setOverrides('printer', ids.Tiger, { swapStrategy: null });
      await t.farm.refreshAll();
      inputs.close();
    }
  });

  it('reads a value set on a place at once, without waiting for the quarter hour', async () => {
    const { settings, inputs } = await fresh();
    try {
      await inputs.visitInput();
      const listener = vi.fn();
      inputs.onChange(listener);
      await settings.setOverrides('place', placeId, { swapThresholdMin: 45 });
      for (const input of [await inputs.visitInput(), (await inputs.snapshot()).input]) {
        expect(byName(input, 'Luna').settings.swapThresholdS).toBe(2700);
        expect(byName(input, 'Mittens').settings.swapThresholdS).toBe(2700);
        expect(byName(input, 'Tiger').settings.swapThresholdS).toBe(7200);
      }
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      await settings.setOverrides('place', placeId, { swapThresholdMin: null });
      inputs.close();
    }
  });

  it('reads the values again after a printer moved', async () => {
    const { settings, inputs } = await fresh();
    await settings.setOverrides('location', cattery, { swapThresholdMin: 60 });
    try {
      expect(byName(await inputs.visitInput(), 'Tiger').settings.swapThresholdS).toBe(7200);
      await t.printers.update(ids.Tiger, { placement: { placeId, row: 0, column: 2 } });
      await t.farm.reload(ids.Tiger);
      expect(byName(await inputs.visitInput(), 'Tiger').settings.swapThresholdS).toBe(3600);
    } finally {
      await t.printers.update(ids.Tiger, { placement: null });
      await t.farm.reload(ids.Tiger);
      await settings.setOverrides('location', cattery, { swapThresholdMin: null });
      inputs.close();
    }
  });

  it('keeps one read while nothing changed', async () => {
    const { settings, inputs } = await fresh();
    const valuesFor = vi.spyOn(settings, 'valuesFor');
    try {
      await inputs.visitInput();
      const afterFirst = valuesFor.mock.calls.length;
      // An ordinary update of a printer that stays where it is drops nothing.
      await t.farm.refresh(ids.Luna);
      await inputs.visitInput();
      await inputs.snapshot();
      await inputs.snapshot();
      expect(valuesFor.mock.calls.length).toBe(afterFirst);
    } finally {
      inputs.close();
    }
  });
});
