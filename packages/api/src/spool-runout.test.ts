import {
  type CurvePoint,
  createFarmHooks,
  emptySnapshot,
  FakeClock,
  type JobSnapshot,
  type PlateVersion,
  type PrinterView,
  type SpoolRunoutNote,
  spoolLengthMm,
  spoolLengthOnPrinter,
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
    printerDensity?: SpoolRunoutDeps['printerDensity'];
    /** The open run prints the one-off upload `u1` instead of the version `v1`. */
    oneOffRun?: boolean;
    uploadCurves?: CurvePoint[][];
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
          : { id: 'run-1', path: 'handles.gcode', versionId: 'v1' }) as Awaited<
          ReturnType<SpoolRunoutDepsRuns['open']>
        >,
    },
    plates: { version: async () => version as never },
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
      runoutChecks: async () => [],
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
        { id: '57', filamentId: '7', remainingG: 20, usedG: 980, registeredAt: null },
      ],
    },
    ...(options.printerDensity === undefined ? {} : { printerDensity: options.printerDensity }),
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
  it('counts the length left at the density the filament has on that printer', async () => {
    const asked: unknown[] = [];
    const { runouts, checks, show } = setup({
      printerDensity: async (printerId, stood) => {
        asked.push([printerId, stood]);
        return printerId === 'socks' ? 1.26 : null;
      },
    });
    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(asked).toContainEqual(['socks', { id: '57', filamentId: '7' }]);
    // 980 g used of 1000 g as Spoolman counted it at 1.24, on a printer where the PLA has 1.26.
    expect(checks.get('run-1')?.leftMm).toBeCloseTo(
      spoolLengthOnPrinter(1000, 980, 1.26, 1.24, 1.75),
      0,
    );
    expect(checks.get('run-1')?.fullMm).toBeCloseTo(spoolLengthMm(1000, 1.26, 1.75), 0);
    await runouts.stop();
  });

  it("keeps Spoolman's density where the printer has none for the filament", async () => {
    const { runouts, checks, show } = setup({ printerDensity: async () => null });
    await show(view({ state: 'printing', printDurationS: 600, filamentUsedMm: 1000 }));
    expect(checks.get('run-1')?.leftMm).toBeCloseTo(6705.8, 0);
    await runouts.stop();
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
