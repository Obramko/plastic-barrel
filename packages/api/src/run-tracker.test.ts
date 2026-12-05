import { Readable } from 'node:stream';
import { longestTarget, type PrinterView } from '@plastic-barrel/core';
import { GCODE_KIND, type NewRun } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { RunTracker } from './run-tracker.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let seeded: SeededCatalog;
let luna: string;
let versionId: string;

const PATH = 'Cat Café/Wand handles x4 v1.gcode';
/** A print whose file defines four handles and a purge line, which is no part. */
const OBJECTS_PATH = 'Cat Café/Wand handles x4 objects.gcode';
const OBJECTS_FILE = ['handle_1', 'handle_2', 'handle_3', 'handle_4', 'purge_line']
  .map((name) => `EXCLUDE_OBJECT_DEFINE NAME=${name} CENTER=10,10`)
  .join('\n');

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const stateOf = async (id: string) => (await t.runs.get(id))?.state;

function newRun(change: Partial<NewRun> = {}): NewRun {
  return {
    printerId: luna,
    printerName: 'Luna',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'starting',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [{ slot: 0, spoolId: '1', filamentId: '11', manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
    ...change,
  };
}

/** A job the printer runs, and a run already at its start. */
async function runPrinting(change: Partial<NewRun> = {}): Promise<string> {
  const run = await t.runs.create(newRun(change));
  await t.hooks.runChanged.promise({ runId: run.id, printerId: luna });
  sim.startPrint(change.path ?? PATH);
  await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
  return run.id;
}

async function orderOf(name: string): Promise<string> {
  const created = await t.orders.create(
    {
      name,
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 4 },
      parts: [],
    },
    null,
  );
  return created.id;
}

beforeAll(async () => {
  t = await createTestApp();
  seeded = await seedCatalog(t.database.db, t.files);
  const version = await t.database.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.handles)
    .executeTakeFirstOrThrow();
  versionId = version.id;
  sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    spoolman: {
      spools: [
        {
          id: 1,
          filamentId: 11,
          material: 'PLA',
          colourHex: '000000',
          remainingG: 900,
          initialG: 1000,
        },
        {
          id: 2,
          filamentId: 12,
          material: 'PLA',
          colourHex: 'ff00ff',
          remainingG: 500,
          initialG: 1000,
        },
      ],
      activeId: 1,
    },
  });
  sim.files.put(PATH, new Uint8Array(4));
  sim.files.put('calibration-cube.gcode', new Uint8Array(4));
  sim.files.put(OBJECTS_PATH, new TextEncoder().encode(OBJECTS_FILE));
  await t.database.db
    .insertInto('plate_version_objects')
    .values(
      ['handle_1', 'handle_2', 'handle_3', 'handle_4', 'purge_line'].map((name, position) => ({
        version_id: versionId,
        position,
        name,
        outline: null,
        part_id: name === 'purge_line' ? null : seeded.parts.handle,
      })),
    )
    .execute();
  const printer = await t.printers.create({
    name: 'Luna',
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  luna = printer.id;
  await t.farm.reload(luna);
  await until('Luna online', () => t.farm.view(luna)?.snapshot.klippy === 'ready');
});

afterEach(async () => {
  // Every test leaves the printer free: its job over, its plate cleared, its run closed.
  const open = await t.runs.open(luna);
  if (open !== null) {
    await t.runs.setState(open.id, 'ended', t.clock.now(), { outcome: 'error' });
  }
  sim.setKlippy('ready');
  const left = t.farm.view(luna)?.snapshot.job.state;
  if (left === 'printing' || left === 'paused') sim.finishPrint('cancelled');
  await until('Luna done', () => {
    const state = t.farm.view(luna)?.snapshot.job.state;
    return state !== 'printing' && state !== 'paused';
  });
  await t.farm.clearPlates([luna], { userId: null, via: 'web' });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('the run tracker', () => {
  it('a run follows its print to complete', async () => {
    const id = await runPrinting();
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    expect(await t.runs.get(id)).toMatchObject({ outcome: 'complete', reason: null });
  });

  it('a run that completes keeps how long it printed, pauses left out', async () => {
    const id = await runPrinting();
    sim.setStatus({ print_stats: { print_duration: 7810 } });
    await until('the time', () => t.farm.view(luna)?.snapshot.job.printDurationS === 7810);
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    expect((await t.runs.get(id))?.printedS).toBe(7810);
  });

  it('a cancelled run keeps no print time', async () => {
    const id = await runPrinting();
    sim.setStatus({ print_stats: { print_duration: 1200 } });
    await until('the time', () => t.farm.view(luna)?.snapshot.job.printDurationS === 1200);
    sim.finishPrint('cancelled');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    expect((await t.runs.get(id))?.printedS).toBeNull();
  });

  it("the print's end counts with its version's time from history while the run is open", async () => {
    const at = t.clock.now();
    await t.runs.create(
      newRun({ state: 'printing', ended: { outcome: 'complete', at, printedS: 5400 } }),
    );
    const historyS = (await t.plates.version(versionId))?.historyS ?? null;
    expect(historyS).not.toBeNull();
    const id = await runPrinting();
    sim.setStatus({ print_stats: { print_duration: 600 } });
    await until(
      'the end from history',
      () => t.farm.view(luna)?.remainingS === (historyS ?? 0) - 600,
    );
    expect(t.farm.view(luna)?.historyTotalS).toBe(historyS);
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await until('history dropped', () => t.farm.view(luna)?.historyTotalS === null);
  });

  it('hears a pause that comes as the print begins, with a time from history', async () => {
    // The farm asks the tracker what a pause loads while the tracker tells the farm the print's time
    // from history: neither may wait for the other (P31a, a printer froze on the simulator).
    await t.runs.create(
      newRun({
        state: 'printing',
        ended: { outcome: 'complete', at: t.clock.now(), printedS: 5400 },
      }),
    );
    const run = await t.runs.create(newRun());
    await t.hooks.runChanged.promise({ runId: run.id, printerId: luna });
    sim.startPrint(PATH);
    await until('printing', () => t.farm.view(luna)?.snapshot.job.state === 'printing');
    sim.pausePrint();
    await until('the run to pause', async () => (await stateOf(run.id)) === 'paused');
    sim.setStatus({ extruder: { temperature: 211 } });
    await until('the view to follow the printer', () =>
      (t.farm.view(luna)?.snapshot.heaters ?? []).some((heater) => heater.temperature === 211),
    );
    const paused = await t.database.db
      .selectFrom('notifications')
      .select('id')
      .where('printer_id', '=', luna)
      .where('kind', '=', 'print_paused')
      .execute();
    expect(paused).toHaveLength(1);
  });

  it('raises run_changed as a run moves', async () => {
    const heard: string[] = [];
    t.hooks.runChanged.tapPromise('tracker-test', async ({ runId }) => {
      heard.push(runId);
    });
    const id = await runPrinting();
    expect(heard).toContain(id);
  });

  it('a cancel on the printer ends the run cancelled', async () => {
    const id = await runPrinting();
    sim.finishPrint('cancelled');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    expect((await t.runs.get(id))?.outcome).toBe('cancelled');
  });

  it('klippy restarting says nothing until it is ready, then ends the run', async () => {
    const id = await runPrinting();
    sim.setKlippy('disconnected');
    await until('Klipper away', () => t.farm.view(luna)?.snapshot.klippy !== 'ready');
    expect(await stateOf(id)).toBe('printing');
    sim.setStatus({ print_stats: { state: 'standby', filename: '' } });
    sim.setKlippy('ready');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    expect(await t.runs.get(id)).toMatchObject({
      outcome: 'error',
      reason: 'the printer stopped printing',
    });
  });

  it('clearing the plate settles the run with no rejects', async () => {
    const orderId = await orderOf('Landing wands');
    const id = await runPrinting({
      allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
    });
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await until('the plate waits', () => t.farm.view(luna)?.state === 'awaiting_clear');
    await t.farm.clearPlates([luna], { userId: null, via: 'web' });
    await until('the settle', async () => (await t.runs.get(id))?.settledAt != null);
    expect((await t.runs.get(id))?.rejects).toEqual({});
  });

  it('a second clear settles nothing more', async () => {
    const orderId = await orderOf('Twice cleared wands');
    const id = await runPrinting({
      allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
    });
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await until('the plate waits', () => t.farm.view(luna)?.state === 'awaiting_clear');
    await t.farm.clearPlates([luna], { userId: null, via: 'web' });
    await until('the settle', async () => (await t.runs.get(id))?.settledAt != null);
    const settledAt = (await t.runs.get(id))?.settledAt;
    await t.hooks.plateCleared.promise({
      printers: [{ id: luna, outcome: 'good' }],
      by: null,
      via: 'printer',
    });
    expect((await t.runs.get(id))?.settledAt).toEqual(settledAt);
  });

  it('a print started from the printer settles the old run’s parts at once', async () => {
    const orderId = await orderOf('Left on the bed wands');
    const id = await runPrinting({
      allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
    });
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await until('the plate waits', () => t.farm.view(luna)?.state === 'awaiting_clear');
    sim.startPrint('calibration-cube.gcode');
    await until('the old run settles', async () => (await t.runs.get(id))?.settledAt !== null);
  });

  it('a cancelled run settles with no rejects', async () => {
    const orderId = await orderOf('Cancelled wands');
    const id = await runPrinting({
      allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
    });
    sim.finishPrint('cancelled');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await t.hooks.plateCleared.promise({
      printers: [{ id: luna, outcome: 'good' }],
      by: null,
      via: 'printer',
    });
    expect((await t.runs.get(id))?.rejects).toEqual({});
    expect((await t.runs.get(id))?.details).toBeNull();
    expect((await t.runs.get(id))?.settledAt).not.toBeNull();
  });

  it('clearing after a complete one-off run settles it', async () => {
    const id = await runPrinting({
      versionId: null,
      yields: {},
      path: 'calibration-cube.gcode',
    });
    sim.finishPrint('complete');
    await until('the end', async () => (await stateOf(id)) === 'ended');
    await t.hooks.plateCleared.promise({
      printers: [{ id: luna, outcome: 'good' }],
      by: null,
      via: 'printer',
    });
    expect((await t.runs.get(id))?.settledAt).not.toBeNull();
  });

  it('a spool change during the print is recorded with its time', async () => {
    const id = await runPrinting();
    t.clock.advance(60_000);
    sim.setActiveSpool(2);
    await until('the change', async () => ((await t.runs.get(id))?.spoolChanges.length ?? 0) > 0);
    expect((await t.runs.get(id))?.spoolChanges).toEqual([
      expect.objectContaining({ slot: 0, spoolId: '2', at: t.clock.now() }),
    ]);
    sim.setActiveSpool(1);
    await until('the way back', async () => (await t.runs.get(id))?.spoolChanges.length === 2);
  });

  it('a restart ends a run that was pre-heating with "the manager restarted"', async () => {
    const preheating = await t.runs.create(newRun({ state: 'preheating' }));
    const restarted = new RunTracker({ ...t, onHookError: () => {}, log: t.app.log });
    await restarted.start();
    expect(await t.runs.get(preheating.id)).toMatchObject({
      state: 'ended',
      outcome: 'error',
      reason: 'the manager restarted',
    });
    await restarted.stop();
  });

  it('a restart keeps following a printing run', async () => {
    const id = await runPrinting();
    const restarted = new RunTracker({ ...t, onHookError: () => {}, log: t.app.log });
    await restarted.start();
    expect(await stateOf(id)).toBe('printing');
    await restarted.stop();
  });

  describe('the nozzle target a job held longest (notifications plan R26)', () => {
    // The tracker counts each snapshot at the clock's time when `printerUpdated` carries it, which
    // is later than the farm's view shows it. A test moves the clock only after that.
    let heard: PrinterView | null = null;

    beforeAll(() => {
      // Tapped after the app's tracker: by the time this listener runs, the tracker counted the view.
      t.hooks.printerUpdated.tapPromise('tracker-test-heard', async (view) => {
        if (view.id === luna) heard = view;
      });
    });

    /**
     * Waits until the tracker has counted a snapshot of Luna that passes `check`, one sent after
     * `heard` was emptied for the change.
     */
    async function counted(what: string, check: (view: PrinterView) => boolean): Promise<void> {
      await until(what, () => heard !== null && check(heard));
    }

    /**
     * Waits until the tracker counts the run's time. Its count starts in the pass that moves the
     * run to printing, after the state is stored, and the job id is read in that pass after it.
     */
    async function counting(id: string): Promise<void> {
      await until('the count to start', async () => (await t.runs.get(id))?.jobId != null);
    }

    /** Sets Luna's nozzle target and waits until the tracker has counted a snapshot with it. */
    async function nozzleAt(targetC: number): Promise<void> {
      heard = null;
      sim.setStatus({ extruder: { target: targetC } });
      await counted(`the nozzle at ${targetC}`, (view) =>
        view.snapshot.heaters.some((h) => h.id === 'extruder' && h.target === targetC),
      );
    }

    async function jobState(state: 'printing' | 'paused'): Promise<void> {
      heard = null;
      if (state === 'paused') sim.setStatus({ print_stats: { state: 'paused' } });
      else sim.resumePrint();
      await counted(`the job ${state}`, (view) => view.snapshot.job.state === state);
    }

    const written = async (id: string) => (await t.runs.get(id))?.nozzleTargets;

    it('a pause writes the count, and a paused job adds nothing to it', async () => {
      const id = await runPrinting();
      await counting(id);
      await nozzleAt(215);
      t.clock.advance(600_000);
      await nozzleAt(230);
      t.clock.advance(3_600_000);
      await jobState('paused');
      await until('the count written', async () => (await written(id))?.['0']?.['230'] === 3600);
      expect(await written(id)).toEqual({ '0': { '215': 600, '230': 3600 } });
      const run = await t.runs.get(id);
      expect(run === null ? null : longestTarget(run, 0)).toBe(230);
      t.clock.advance(1_800_000);
      await jobState('printing');
      t.clock.advance(60_000);
      sim.finishPrint('complete');
      await until('the end written', async () => (await written(id))?.['0']?.['230'] === 3660);
      expect(await written(id)).toEqual({ '0': { '215': 600, '230': 3660 } });
      await nozzleAt(0);
    });

    it('a restart goes on from the written count', async () => {
      // What a manager wrote before it restarted: this tracker never saw that time.
      const run = await t.runs.create(newRun());
      await t.runs.setNozzleTargets(run.id, { '0': { '215': 3000 } });
      await t.hooks.runChanged.promise({ runId: run.id, printerId: luna });
      sim.startPrint(PATH);
      await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
      await counting(run.id);
      await nozzleAt(215);
      t.clock.advance(600_000);
      await jobState('paused');
      await until(
        'the count written',
        async () => (await written(run.id))?.['0']?.['215'] === 3600,
      );
      sim.finishPrint('cancelled');
      await until('the end', async () => (await stateOf(run.id)) === 'ended');
      await nozzleAt(0);
    });
  });

  it('the job id is read once the run prints', async () => {
    const id = await runPrinting();
    await until('the job id', async () => (await t.runs.get(id))?.jobId !== null);
    expect((await t.runs.get(id))?.jobId).toMatch(/^0+[0-9a-f]+$/);
  });

  describe('objects excluded during a print', () => {
    /** A run of four handles for a fresh order, printing the file that defines the objects. */
    async function printingObjects() {
      const orderId = await orderOf('Excluded wands');
      const id = await runPrinting({
        path: OBJECTS_PATH,
        allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
      });
      return { id, orderId };
    }
    const excludedOf = async (id: string) => (await t.runs.get(id))?.excludedObjects?.length ?? 0;

    it('an exclusion is stored on the run while the print runs', async () => {
      const { id } = await printingObjects();
      expect(await excludedOf(id)).toBe(0);
      const changed: string[] = [];
      t.hooks.runChanged.tapPromise('tracker-test-run', async ({ runId }) => {
        changed.push(runId);
      });
      sim.excludeObject('handle_2');
      await until('the exclusion', async () => (await excludedOf(id)) === 1);
      expect((await t.runs.get(id))?.excludedObjects).toEqual(['HANDLE_2']);
      // The stored list is not a reject yet: those wait for the settle.
      expect((await t.runs.get(id))?.rejects).toEqual({});
      expect(changed).toContain(id);
    });

    it('taking the object back restores it', async () => {
      const { id } = await printingObjects();
      sim.excludeObject('handle_1');
      await until('the exclusion', async () => (await excludedOf(id)) === 1);
      sim.setStatus({ exclude_object: { excluded_objects: [] } });
      await until('the object back', async () => (await excludedOf(id)) === 0);
      expect((await t.runs.get(id))?.excludedObjects).toEqual([]);
    });

    it('a plain clear keeps the excluded clip rejected', async () => {
      const { id } = await printingObjects();
      sim.excludeObject('handle_3');
      // The end follows at once: the list is stored once more when the print ends.
      sim.finishPrint('complete');
      await until('the end', async () => (await stateOf(id)) === 'ended');
      await until('the plate waits', () => t.farm.view(luna)?.state === 'awaiting_clear');
      expect((await t.runs.get(id))?.excludedObjects).toEqual(['HANDLE_3']);
      await t.farm.clearPlates([luna], { userId: null, via: 'web' });
      await until('the parts', async () => (await t.runs.get(id))?.settledAt !== null);
      expect((await t.runs.get(id))?.rejects).toEqual({ [seeded.parts.handle]: 1 });
    });

    it('an object mapped to not a part changes nothing', async () => {
      const { id } = await printingObjects();
      sim.excludeObject('purge_line');
      await until('the list', async () => (await t.runs.get(id))?.excludedObjects?.length === 1);
      sim.finishPrint('complete');
      await until('the end', async () => (await stateOf(id)) === 'ended');
      await until('the plate waits', () => t.farm.view(luna)?.state === 'awaiting_clear');
      await t.farm.clearPlates([luna], { userId: null, via: 'web' });
      await until('the settle', async () => (await t.runs.get(id))?.settledAt != null);
      expect((await t.runs.get(id))?.rejects).toEqual({});
    });

    it('a printer without exclude_object stores nothing and changes nothing', async () => {
      const bare = await MoonrakerSim.start({ apiKey: 'cat-key' });
      try {
        bare.withoutExcludeObject();
        bare.files.put(OBJECTS_PATH, new TextEncoder().encode(OBJECTS_FILE));
        const socks = await t.printers.create({
          name: 'Socks',
          adapter: 'moonraker',
          baseUrl: bare.url,
          apiKey: 'cat-key',
        });
        await t.farm.reload(socks.id);
        await until('Socks online', () => t.farm.view(socks.id)?.snapshot.klippy === 'ready');
        const run = await t.runs.create(
          newRun({ printerId: socks.id, printerName: 'Socks', path: OBJECTS_PATH }),
        );
        await t.hooks.runChanged.promise({ runId: run.id, printerId: socks.id });
        bare.startPrint(OBJECTS_PATH);
        await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
        expect(t.farm.view(socks.id)?.snapshot.job.excludedObjects).toBeNull();
        bare.finishPrint('complete');
        await until('the end', async () => (await stateOf(run.id)) === 'ended');
        expect((await t.runs.get(run.id))?.excludedObjects).toBeNull();
      } finally {
        await bare.stop();
      }
    });

    it('a restarted Klipper does not wipe the stored list', async () => {
      const { id } = await printingObjects();
      sim.excludeObject('handle_4');
      await until('the exclusion', async () => (await excludedOf(id)) === 1);
      sim.setKlippy('disconnected');
      await until('Klipper away', () => t.farm.view(luna)?.snapshot.klippy !== 'ready');
      sim.setStatus({ print_stats: { state: 'standby', filename: '' } });
      sim.setStatus({ exclude_object: { excluded_objects: [] } });
      sim.setKlippy('ready');
      await until('the end', async () => (await stateOf(id)) === 'ended');
      expect((await t.runs.get(id))?.excludedObjects).toEqual(['HANDLE_4']);
    });
  });

  describe('a print the manager did not start', () => {
    const ownRun = () => t.runs.open(luna);
    const OTHER_PATH = 'Wand handles x4 renamed.gcode';
    let sha256: string;

    /** The record of `PATH` as the printer lists the file now. */
    async function recordPath(version = versionId): Promise<void> {
      const entries = await t.farm.adapter(luna)?.gcodeDirectory?.('Cat Café');
      const entry = entries?.find((candidate) => candidate.path === PATH);
      if (entry === undefined) throw new Error('The file is not listed');
      await t.printerFiles.record(
        luna,
        {
          path: PATH,
          versionId: version,
          plateId: seeded.plates.handles,
          sha256,
          sizeBytes: entry.sizeBytes,
          modifiedAt: entry.modifiedAt,
          origin: 'uploaded',
        },
        t.clock.now(),
      );
    }

    beforeAll(async () => {
      sha256 = (await t.plateFiles.files(versionId)).marked ?? 'a'.repeat(64);
      sim.files.put(OTHER_PATH, new Uint8Array(4));
    });

    it('a recorded file started on the printer’s screen is a printer run', async () => {
      await recordPath();
      sim.startPrint(PATH);
      await until('the run', async () => (await ownRun()) !== null);
      expect(await ownRun()).toMatchObject({
        source: 'printer',
        versionId,
        path: PATH,
        startedBy: null,
        state: 'printing',
        allocation: [],
        yields: { [seeded.parts.handle]: 4 },
      });
    });

    it('it settles when the plate is cleared', async () => {
      await recordPath();
      sim.startPrint(PATH);
      await until('the run', async () => (await ownRun()) !== null);
      const id = (await ownRun())?.id ?? '';
      sim.finishPrint('complete');
      await until('the end', async () => (await stateOf(id)) === 'ended');
      expect((await t.runs.get(id))?.settledAt).toBeNull();
      await t.hooks.plateCleared.promise({
        printers: [{ id: luna, outcome: 'good' }],
        by: null,
        via: 'printer',
      });
      await until('the settle', async () => (await t.runs.get(id))?.settledAt !== null);
    });

    describe('a one-off file', () => {
      const ONE_OFF = 'One-off/Keychain cat.gcode';

      async function recordOneOff(): Promise<string> {
        const stored = await t.files.put(Readable.from([Buffer.from('; keychain\n')]), GCODE_KIND);
        const upload = await t.uploads.create({
          originalName: 'Keychain cat.gcode',
          source: 'browser',
          sentBy: null,
          slicerEndpointId: null,
          sha256: stored.sha256,
          thumbnailSha256: null,
          printRequested: false,
          analysis: {} as never,
          proposal: {} as never,
          reasons: [],
        });
        await t.uploads.makeOneOff(upload.id, null);
        const entries = await t.farm.adapter(luna)?.gcodeDirectory?.('One-off');
        const entry = entries?.find((candidate) => candidate.path === ONE_OFF);
        if (entry === undefined) throw new Error('The file is not listed');
        await t.printerFiles.record(
          luna,
          {
            path: ONE_OFF,
            versionId: null,
            plateId: null,
            uploadId: upload.id,
            sha256: stored.sha256,
            sizeBytes: entry.sizeBytes,
            modifiedAt: entry.modifiedAt,
            origin: 'uploaded',
          },
          t.clock.now(),
        );
        return upload.id;
      }

      const uploadOf = async (runId: string) =>
        (
          await t.database.db
            .selectFrom('print_runs')
            .select('upload_id')
            .where('id', '=', runId)
            .executeTakeFirstOrThrow()
        ).upload_id;

      it('started on the printer’s screen is a printer run of the upload, with no version', async () => {
        sim.files.put(ONE_OFF, new Uint8Array(6));
        const uploadId = await recordOneOff();
        sim.startPrint(ONE_OFF);
        await until('the run', async () => (await ownRun()) !== null);
        const run = await ownRun();
        expect(run).toMatchObject({
          source: 'printer',
          versionId: null,
          path: ONE_OFF,
          startedBy: null,
          allocation: [],
          yields: {},
        });
        expect(await uploadOf(run?.id ?? '')).toBe(uploadId);
      });

      it('once linked to a plate, its copy is an imported file of the version, still recognised', async () => {
        sim.files.put(ONE_OFF, new Uint8Array(7));
        const uploadId = await recordOneOff();
        await t.database.db
          .transaction()
          .execute((trx) => t.uploads.markConfirmed(trx, uploadId, versionId, null));
        const [record] = (await t.printerFiles.forPrinter(luna)).filter(
          (file) => file.path === ONE_OFF,
        );
        // No marker in it, so it is no copy the farm uploaded of the version.
        expect(record).toMatchObject({ versionId, uploadId, origin: 'adopted' });
        sim.startPrint(ONE_OFF);
        await until('the run', async () => (await ownRun()) !== null);
        const run = await ownRun();
        // A print of the version now, as any start of a version's file from the screen.
        expect(run).toMatchObject({ source: 'printer', versionId, path: ONE_OFF });
      });

      it('a file that changed since is external', async () => {
        sim.files.put(ONE_OFF, new Uint8Array(6));
        await recordOneOff();
        sim.files.put(ONE_OFF, new Uint8Array(9));
        sim.startPrint(ONE_OFF);
        await until('the run', async () => (await ownRun()) !== null);
        const run = await ownRun();
        expect(run).toMatchObject({ source: 'external', versionId: null });
        expect(await uploadOf(run?.id ?? '')).toBeNull();
      });
    });

    it('a recorded path whose file changed is not that version', async () => {
      await recordPath();
      sim.files.put(PATH, new Uint8Array(9));
      sim.startPrint(PATH);
      await until('the run', async () => (await ownRun()) !== null);
      expect(await ownRun()).toMatchObject({ source: 'external', versionId: null });
    });

    it('a person’s own file is external', async () => {
      sim.startPrint('calibration-cube.gcode');
      await until('the run', async () => (await ownRun()) !== null);
      expect(await ownRun()).toMatchObject({
        source: 'external',
        versionId: null,
        yields: {},
        path: 'calibration-cube.gcode',
      });
    });

    it('a renamed copy of two slots gets a row for each', async () => {
      const plate = await t.plates.get(seeded.plates.mice);
      const twoSlots = plate?.versions.find((version) => version.slots.length === 2);
      sim.startPrint(OTHER_PATH);
      await until('the run', async () => (await ownRun()) !== null);
      sim.emitConsole(`// action:plastic_barrel_version ${twoSlots?.id}`);
      await until('the version', async () => (await ownRun())?.versionId === twoSlots?.id);
      expect((await ownRun())?.slots.map((slot) => slot.slot)).toEqual([0, 1]);
    });

    it('the marker identifies a renamed copy', async () => {
      sim.startPrint(OTHER_PATH);
      await until('the run', async () => (await ownRun()) !== null);
      sim.emitConsole(`// action:plastic_barrel_version ${versionId}`);
      await until('the version', async () => (await ownRun())?.versionId === versionId);
      expect(await ownRun()).toMatchObject({
        source: 'printer',
        yields: { [seeded.parts.handle]: 4 },
      });
    });

    it('a print found with a version of two slots records the second as unknown', async () => {
      const plate = await t.plates.get(seeded.plates.mice);
      const twoSlots = plate?.versions.find((version) => version.slots.length === 2);
      await recordPath(twoSlots?.id);
      sim.startPrint(PATH);
      await until('the run', async () => (await ownRun()) !== null);
      expect((await ownRun())?.slots).toEqual([
        { slot: 0, spoolId: '1', filamentId: expect.anything(), manual: null },
        { slot: 1, spoolId: null, filamentId: null, manual: null },
      ]);
    });
  });
});
