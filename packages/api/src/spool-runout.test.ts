import {
  type CurvePoint,
  createFarmHooks,
  emptySnapshot,
  FakeClock,
  type JobSnapshot,
  type PlateVersion,
  type PrinterView,
  type RunLoop,
  type RunoutCheck,
  type SpoolRunoutNote,
  spoolLengthMm,
} from '@plastic-barrel/core';
import type { StoredRunoutCheck } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { runoutTool, SpoolRunouts } from './spool-runout.ts';

const version: PlateVersion = {
  id: 'v1',
  number: 1,
  createdAt: new Date('2026-11-01T00:00:00Z'),
  durationS: 3600,
  historyS: null,
  bedTempC: 60,
  yields: { handle: 4 },
  slots: [{ slot: 0, filamentProfileId: 'pla', grams: 100, feed: 'tool', nozzleC: null }],
  roles: [],
  hasFile: true,
};

const spool = {
  id: '57',
  filamentId: '7',
  material: 'PLA',
  colour: 'Pink',
  remainingG: 20,
  initialG: 1000,
  source: 'spoolman' as const,
};

function view(job: Partial<JobSnapshot>, extra: Partial<PrinterView> = {}): PrinterView {
  const snapshot = emptySnapshot('online');
  return {
    id: 'socks',
    snapshot: {
      ...snapshot,
      klippy: 'ready',
      job: { ...snapshot.job, filename: 'handles.gcode', ...job },
    },
    spool,
    pauseCause: null,
    ...extra,
  } as unknown as PrinterView;
}

/** A one-off file's reading as a version: the same slicer filament, so the same runout. */
const oneOff: PlateVersion = { ...version, id: 'u1', number: 0, yields: {} };

function setup(
  options: {
    /** The density the PLA has on the printer, for a spool list corrected with it. */
    density?: number | null;
    /** Grams left on spool 57 by the farm; 20, which is Spoolman's, when left out. */
    leftG?: number;
    /** The open run prints the one-off upload `u1` instead of the version `v1`. */
    oneOffRun?: boolean;
    uploadCurves?: CurvePoint[][];
    /** What the run prints, in place of `version`. */
    prints?: PlateVersion;
    /** The loop of a file that prints its plate again and again, when the run is a pass of it. */
    loop?: RunLoop;
    /** The past runouts of the farm, newest first. */
    history?: RunoutCheck[];
  } = {},
) {
  const hooks = createFarmHooks();
  const notes: Array<SpoolRunoutNote | null> = [];
  let current: PrinterView | null = null;
  const points = new Map<string, CurvePoint[]>();
  const checks = new Map<string, StoredRunoutCheck>();
  const runouts = new SpoolRunouts({
    farm: {
      view: () => current,
      noteSpoolRunout: async (_id, note) => {
        notes.push(note);
      },
    },
    hooks,
    runs: {
      open: async () =>
        (options.oneOffRun === true
          ? { id: 'run-1', path: 'handles.gcode', versionId: null, uploadId: 'u1' }
          : {
              id: 'run-1',
              path: 'handles.gcode',
              versionId: 'v1',
              loop: options.loop,
            }) as unknown as Awaited<ReturnType<SpoolRunoutDepsRuns['open']>>,
    },
    plates: { version: async () => (options.prints ?? version) as never },
    oneOffVersion: async (id) => (id === 'u1' ? oneOff : null),
    curves: {
      curve: async (id) => points.get(id) ?? [],
      addPoint: async (id, point) => {
        points.set(id, [...(points.get(id) ?? []), point]);
      },
      versionCurves: async () => [],
      uploadCurves: async (id) => (id === 'u1' ? (options.uploadCurves ?? []) : []),
      check: async (id) => checks.get(id) ?? null,
      setCheck: async (id, check) => {
        checks.set(id, { ...check });
      },
      runoutChecks: async () => options.history ?? [],
    },
    spoolman: {
      filaments: async () => [
        {
          id: '7',
          name: 'Cat PLA Pink',
          vendor: null,
          material: 'PLA',
          colourHex: '#ff88aa',
          multiColourHexes: null,
          multiColourKind: null,
          density: 1.24,
          diameterMm: 1.75,
        },
      ],
      spools: async () => [
        {
          id: '57',
          filamentId: '7',
          remainingG: options.leftG ?? 20,
          spoolmanG: 20,
          usedG: 980,
          wholeG: 1000,
          registeredAt: null,
        },
        { id: '58', filamentId: '7', remainingG: 70, usedG: 930, registeredAt: null },
        { id: '59', filamentId: '7', remainingG: 900, usedG: 100, registeredAt: null },
      ],
    },
    ...(options.density === undefined
      ? {}
      : { densities: { on: async () => () => options.density ?? 1.24 } }),
    clock: new FakeClock(new Date('2026-11-12T20:00:00Z')),
    onHookError: (error) => {
      throw error;
    },
  });
  runouts.start();
  const show = async (next: PrinterView) => {
    current = next;
    await hooks.printerUpdated.promise(next);
    // Let the tracker's own line of work finish.
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return { runouts, notes, points, checks, show };
}

type SpoolRunoutDeps = ConstructorParameters<typeof SpoolRunouts>[0];
type SpoolRunoutDepsRuns = SpoolRunoutDeps['runs'];

describe('SpoolRunouts', () => {
  it('records the run, places the runout on the slicer filament and checks it at the runout', async () => {
    const { runouts, notes, points, checks, show } = setup();

    // Heating: nothing extruded yet, nothing recorded.
    await show(view({ state: 'printing', printDurationS: 120, filamentUsedMm: 0 }));
    expect(points.get('run-1')).toBeUndefined();

    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(points.get('run-1')).toEqual([{ s: 600, mm: 1000, tool: null }]);
    // 100 g over an hour is 9.31 mm/s. 20 g are left of a 1000 g spool, ±5 % of the whole (50 g):
    // the spool may run out from now until 70 g on, 2520 s.
    const note = notes.at(-1);
    expect(note?.atPrintS).toBe(600);
    expect(note?.fromS).toBe(0);
    expect(note?.toS).toBeCloseTo(2520, -1);
    expect(note?.untilEnd).toBe(false);
    // Without past runouts the spool ends where Spoolman says: 20 g, 720 s.
    expect(note?.likely?.atS).toBeCloseTo(720, -1);
    expect(note?.likely?.tool).toBeNull();
    expect(checks.get('run-1')).toMatchObject({ spoolId: '57', fromMm: 1000, runoutMm: null });
    expect(checks.get('run-1')?.leftMm).toBeCloseTo(6705.8, 0);
    expect(checks.get('run-1')?.fullMm).toBeCloseTo(335_283.6, 0);

    await show(
      view(
        { state: 'paused', printDurationS: 1300, filamentUsedMm: 7500, pauseCause: 'runout' },
        { pauseCause: 'runout' },
      ),
    );
    expect(checks.get('run-1')?.runoutMm).toBe(7500);

    await show(view({ state: 'complete', printDurationS: 3700, filamentUsedMm: 33_000 }));
    expect(points.get('run-1')?.at(-1)).toEqual({ s: 3700, mm: 33_000, tool: null });
    expect(notes.at(-1)).toBeNull();
    await runouts.stop();
  });

  it('places the likely moment by how much such spools gave before', async () => {
    // Three spools gave 1 % of the whole less than Spoolman said: 10 g of this one's 20.
    const early: RunoutCheck = {
      filamentId: '7',
      material: 'PLA',
      fromMm: 0,
      leftMm: 5000,
      fullMm: 100_000,
      runoutMm: 4000,
    };
    const { runouts, notes, show } = setup({ history: [early, early, early] });
    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(notes.at(-1)?.likely?.atS).toBeCloseTo(360, -1);
    await runouts.stop();
  });

  it('has no likely moment for a spool that only may run short', async () => {
    // 100 g for a plate of 100 g, of which 1000 mm (3 g) are used: it lasts by its weight.
    const { runouts, notes, show } = setup({ leftG: 100 });
    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(notes.at(-1)).toMatchObject({ untilEnd: true, likely: null });
    await runouts.stop();
  });

  it('counts the filament of a pass alone in a file that repeats its plate', async () => {
    // Two passes went before this one, which has used 1000 mm.
    const loop = { id: 'run-0', pass: 3, markMm: 67_000, markS: 7200, auto: true };
    const { runouts, notes, points, show } = setup({ loop });
    await show(view({ state: 'printing', printDurationS: 7210, filamentUsedMm: 67_020 }));
    expect(points.get('run-1')).toBeUndefined();
    await show(view({ state: 'printing', printDurationS: 7800, filamentUsedMm: 68_000 }));
    expect(points.get('run-1')).toEqual([{ s: 7800, mm: 1000, tool: null }]);
    expect(notes.at(-1)).toMatchObject({ atPrintS: 7800, fromS: 0, untilEnd: false });
    await runouts.stop();
  });

  it('places the runout of a start from when it prints', async () => {
    const { runouts } = setup();
    const printAt = new Date('2026-11-12T20:10:00Z');
    const out = await runouts.forStart({
      printerId: 'socks',
      version,
      spools: new Map([[0, spool]]),
      printAt,
      extrudeFactor: 1,
    });
    // From 0 mm: 20 g left of a 1000 g spool, ±5 % of the whole (50 g): from the print's start to 2520 s.
    expect(out).toEqual([
      {
        slot: 0,
        from: new Date(printAt.getTime()),
        to: new Date(printAt.getTime() + 2_520_000),
        untilEnd: false,
      },
    ]);
  });
});

describe('SpoolRunouts of a plate that two heads print (untracked filament per head 10.5)', () => {
  const both: PlateVersion = {
    ...version,
    slots: [0, 1].map((slot) => ({
      slot,
      filamentProfileId: 'pla',
      grams: 100,
      feed: 'tool',
      nozzleC: null,
    })),
  };
  const on = (tool: number, id: string | null, untracked: object | null = null) => ({
    tool,
    spool: id === null ? null : { ...spool, id },
    untracked,
    untrackedLast: null,
    empty: null,
  });
  /** T0 prints, with these spools on the heads. */
  const printing = (tools: ReturnType<typeof on>[], filamentUsedMm = 1000) => {
    const shown = view(
      { state: 'printing', printDurationS: 600, filamentUsedMm },
      { tools: tools as never, spool: (tools[0]?.spool ?? null) as PrinterView['spool'] },
    );
    return { ...shown, snapshot: { ...shown.snapshot, activeTool: 0 } };
  };

  it('names the head whose spool is short while the other prints', async () => {
    const { runouts, notes, checks, show } = setup({ prints: both });
    await show(printing([on(0, '59'), on(1, '57')]));
    expect(notes.at(-1)).toMatchObject({ tool: 1 });
    // The check that measures the estimate stays with the head that prints.
    expect(checks.get('run-1')).toMatchObject({ spoolId: '59', tool: 0 });
    // Someone changes the spool on T1 while T0 still prints: nothing is short any more.
    await show(printing([on(0, '59'), on(1, '59')]));
    expect(notes.at(-1)).toBeNull();
    await runouts.stop();
  });

  it('gives the earlier of two', async () => {
    const { runouts, notes, show } = setup({ prints: both });
    await show(printing([on(0, '58'), on(1, '57')]));
    expect(notes.at(-1)).toMatchObject({ tool: 1, fromS: 0, likely: { tool: 1 } });
    await show(printing([on(0, '57'), on(1, '58')]));
    expect(notes.at(-1)).toMatchObject({ tool: 0, fromS: 0 });
    await runouts.stop();
  });

  it('warns about one head while the other prints without tracking', async () => {
    const { runouts, notes, checks, show } = setup({ prints: both });
    await show(printing([on(0, null, { since: new Date(0), entries: [] }), on(1, '57')]));
    expect(notes.at(-1)).toMatchObject({ tool: 1 });
    expect(checks.get('run-1')).toBeUndefined();
    await runouts.stop();
  });

  it('leaves out a head the file uses no filament of', async () => {
    const slots = both.slots.map((slot) => (slot.slot === 1 ? { ...slot, grams: 0 } : slot));
    const { runouts, notes, show } = setup({ prints: { ...both, slots } });
    await show(printing([on(0, '59'), on(1, '57')]));
    expect(notes).toEqual([]);
    await runouts.stop();
  });
});

describe('SpoolRunouts of a one-off file', () => {
  it("follows the run from the file's reading as a version's run follows its version", async () => {
    const { runouts, notes, points, checks, show } = setup({ oneOffRun: true });
    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(points.get('run-1')).toEqual([{ s: 600, mm: 1000, tool: null }]);
    expect(notes.at(-1)?.toS).toBeCloseTo(2520, -1);
    expect(checks.get('run-1')).toMatchObject({ spoolId: '57', fromMm: 1000 });
    await runouts.stop();
  });

  it("places a start's runout on the file's own recorded runs", async () => {
    // Two runs that used 60 000 mm in an hour, faster than the slicer's 100 g: the runout comes sooner.
    const recorded = [
      { s: 0, mm: 0, tool: null },
      { s: 3600, mm: 60_000, tool: null },
    ];
    const { runouts } = setup({ uploadCurves: [recorded, recorded] });
    const printAt = new Date('2026-11-12T20:10:00Z');
    const start = { printerId: 'socks', spools: new Map([[0, spool]]), printAt, extrudeFactor: 1 };
    const fromSlicer = await runouts.forStart({ ...start, version: oneOff });
    const fromRuns = await runouts.forStart({ ...start, version: oneOff, uploadId: 'u1' });
    expect(fromRuns[0]?.to.getTime()).toBeLessThan(fromSlicer[0]?.to.getTime() ?? 0);
  });
});

describe('SpoolRunouts with a density per printer', () => {
  const first = view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 });

  it('turns the grams left into length at the density the filament has on that printer', async () => {
    // 980 g used of 1000 g as Spoolman counted it at 1.24, on a printer where the PLA has 1.26.
    const leftG = 1000 - (980 * 1.26) / 1.24;
    const { runouts, checks, show } = setup({ density: 1.26, leftG });
    await show(first);
    // The whole spool at 1.26 less what Moonraker reported, whatever the grams are called.
    const usedMm = spoolLengthMm(980, 1.24, 1.75);
    const wholeMm = spoolLengthMm(1000, 1.26, 1.75);
    expect(Math.abs((checks.get('run-1')?.leftMm ?? 0) - (wholeMm - usedMm))).toBeLessThan(1);
    expect(checks.get('run-1')?.fullMm).toBeCloseTo(wholeMm, 0);
    await runouts.stop();
  });

  it('is right for a spool that stood on another printer before', async () => {
    // 500 g by Spoolman on Tom at 1.22, then 480 g on Socks at 1.26.
    const leftG = 1000 - (500 * 1.22) / 1.24 - (480 * 1.26) / 1.24;
    const { runouts, checks, show } = setup({ density: 1.26, leftG });
    await show(first);
    expect(checks.get('run-1')?.leftMm).toBeCloseTo(spoolLengthMm(leftG, 1.26, 1.75), 0);
    await runouts.stop();
  });

  it("keeps Spoolman's density where the printer has none for the filament", async () => {
    const { runouts, checks, show } = setup({ density: null });
    await show(first);
    expect(checks.get('run-1')?.leftMm).toBeCloseTo(6705.8, 0);
    await runouts.stop();
  });

  it('spreads the slicer’s grams over the print as length at the slicer’s own density', async () => {
    const printAt = new Date('2026-11-12T20:00:00Z');
    const runoutS = async (slicerDensity?: number) => {
      const slots = version.slots.map((slot) => ({
        ...slot,
        ...(slicerDensity === undefined ? {} : { slicerDensity }),
      }));
      const { runouts } = setup();
      const [runout] = await runouts.forStart({
        printerId: 'socks',
        version: { ...version, slots },
        spools: new Map([[0, spool]]),
        printAt,
        extrudeFactor: 1,
      });
      if (runout === undefined) throw new Error('No runout');
      // The middle of the period, which its width does not move.
      return (runout.from.getTime() + runout.to.getTime()) / 2000 - printAt.getTime() / 1000;
    };
    // Less length for the same grams, so the spool lasts longer.
    expect((await runoutS(1.302)) / (await runoutS())).toBeCloseTo(1.302 / 1.24, 2);
  });
});

describe('runoutTool', () => {
  const slot = (n: number, feed: 'tool' | 'pause' | 'unit') => ({
    slot: n,
    filamentProfileId: 'pla',
    grams: 10,
    feed,
    nozzleC: null,
  });

  it('counts a plate of one filament on all tools, a plate of tools per tool, and none at pauses', () => {
    expect(runoutTool({ slots: [slot(0, 'tool')] }, 1)).toBeNull();
    expect(runoutTool({ slots: [slot(0, 'tool'), slot(1, 'tool')] }, 1)).toBe(1);
    expect(runoutTool({ slots: [slot(0, 'tool'), slot(1, 'pause')] }, 0)).toBeUndefined();
  });
});
