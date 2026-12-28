import { randomUUID } from 'node:crypto';
import type { FileRepeat, PrintRun } from '@plastic-barrel/core';
import { type NewRun, RejectReasonRepository } from '@plastic-barrel/db';
import type { MoonrakerSim, SimJobStatus } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';
import type { EndingPass } from './run-loops.ts';
import { RunOutcomes } from './run-outcomes.ts';

/** Five passes of 1000 mm between a tenth and nine tenths of the file. */
const FIVE: FileRepeat = { passes: 5, from: 0.1, to: 0.9, filamentMm: 1000, inner: [] };
const PATH = 'Wand handles belt.gcode';
const FIRST = { pass: 1, markMm: 0, markS: 0 };

let farm: PrintFarm;
let mittens: string;
let sim: MoonrakerSim;
let plateId: string;
/** Four handles a pass; the version of the file with five passes. */
let versionId: string;
let session: string;
let luna: string;

beforeAll(async () => {
  farm = await printFarm();
  ({ id: mittens, sim } = await farm.addPrinter('Mittens'));
  sim.files.put(PATH, new Uint8Array(4));
  const plate = await farm.t.plates.create({
    name: 'Wand handles belt',
    printerProfileId: farm.catTower,
    requiredTags: [],
  });
  plateId = plate.id;
  luna = (await farm.t.createUser('luna', 'whiskers-and-paws', ['admin'])).id;
  session = await farm.t.login('luna', 'whiskers-and-paws');
  versionId = await version(FIVE);
}, 30_000);

afterEach(async () => {
  const { t } = farm;
  if (t.farm.view(mittens)?.snapshot.klippy !== 'ready') sim.setKlippy('ready');
  await until('Klipper ready', () => t.farm.view(mittens)?.snapshot.klippy === 'ready');
  await t.reconciler.reconcile(mittens);
  const state = t.farm.view(mittens)?.snapshot.job.state;
  if (state === 'printing' || state === 'paused') sim.finishPrint('cancelled');
  await until('the job to end', () => {
    const now = t.farm.view(mittens)?.snapshot.job.state;
    return now !== 'printing' && now !== 'paused';
  });
  const open = await t.runs.open(mittens);
  if (open !== null) await t.runs.setState(open.id, 'ended', t.clock.now(), { outcome: 'error' });
  await t.farm.clearPlates([mittens], { userId: null, via: 'web' });
  sim.setStatus({ exclude_object: { excluded_objects: [] } });
});

afterAll(async () => {
  await farm?.close();
});

async function version(repeat: FileRepeat): Promise<string> {
  const added = await farm.t.plates.addVersion(plateId, {
    yields: { [farm.handle]: 4 },
    slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 3 }],
    bedTempC: 60,
    durationS: 100,
    repeat,
  });
  return added.id;
}

/** The run of the first pass, four handles, at the start of its print. */
function firstPass(change: Partial<NewRun> = {}): NewRun {
  farm.t.clock.advance(1000);
  return {
    printerId: mittens,
    printerName: 'Mittens',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'starting',
    yields: { [farm.handle]: 4 },
    allocation: [{ orderId: null, partId: farm.handle, count: 4 }],
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: farm.t.clock.now(),
    loop: FIRST,
    ...change,
  };
}

async function get(id: string): Promise<PrintRun> {
  const run = await farm.t.runs.get(id);
  if (run === null) throw new Error('No run');
  return run;
}

async function printing(change: Partial<NewRun> = {}): Promise<string> {
  const run = await farm.t.runs.create(firstPass(change));
  await farm.t.hooks.runChanged.promise({ runId: run.id, printerId: mittens });
  sim.setTime(farm.t.clock.now());
  sim.startPrint(PATH);
  await until('the run to print', async () => (await get(run.id)).state === 'printing');
  return run.id;
}

/** The printer stands at this share of the file with this much filament used; the farm has seen it. */
async function stands(progress: number, filamentMm: number): Promise<void> {
  sim.setStatus({
    virtual_sdcard: { progress },
    print_stats: { filament_used: filamentMm, print_duration: filamentMm / 10 },
  });
  await until('the position', () => {
    const job = farm.t.farm.view(mittens)?.snapshot.job;
    return job?.progress === progress && job.filamentUsedMm === filamentMm;
  });
}

const outcomes = () =>
  new RunOutcomes({
    ...farm.t,
    rejectReasons: new RejectReasonRepository(farm.t.database.db),
    onHookError: (error) => {
      throw error;
    },
  });

/** The pass about to end. The tracker hears that the run prints after the database says so. */
async function ending(): Promise<EndingPass | null> {
  await until('the pass about to end', () => farm.t.tracker.ending(mittens) !== null);
  return farm.t.tracker.ending(mittens);
}

const ended = (id: string) => until('the end', async () => (await get(id)).state === 'ended');
const loopOf = (id: string) => farm.t.runs.ofLoop(id);
/** The run of this pass, once it is under way. */
async function pass(id: string, number: number): Promise<PrintRun> {
  await until(`pass ${number}`, async () => (await loopOf(id)).at(-1)?.loop?.pass === number);
  const run = (await loopOf(id)).at(-1);
  if (run === undefined) throw new Error('No run');
  return run;
}

/** Two finished passes and a tenth of the third. */
async function twoPasses(id: string): Promise<PrintRun> {
  await stands(0.85, 950);
  await stands(0.12, 1020);
  await pass(id, 2);
  await stands(0.85, 1950);
  await stands(0.18, 2100);
  return pass(id, 3);
}

describe('a file that repeats its plate', { timeout: 20_000 }, () => {
  it('is one print for each pass: when the position goes back one ends and the next begins', async () => {
    const id = await printing();
    const heard: string[] = [];
    farm.t.hooks.runChanged.tapPromise('run-loops-test', async ({ runId }) => {
      heard.push(runId);
    });
    await stands(0.85, 950);
    expect(await loopOf(id)).toHaveLength(1);
    heard.length = 0;
    await stands(0.12, 1020);
    const second = await pass(id, 2);
    await until('the news', () => heard.includes(id) && heard.includes(second.id));
    expect(await get(id)).toMatchObject({
      state: 'ended',
      outcome: 'complete',
      printedS: 102,
      rejects: {},
      details: null,
    });
    expect((await get(id)).settledAt).not.toBeNull();
    expect(second).toMatchObject({
      state: 'printing',
      yields: { [farm.handle]: 4 },
      loop: { id, pass: 2, markMm: 1020, markS: 102, auto: true },
    });
  });

  it('started by a person is the first pass of its loop at once', async () => {
    const runId = await farm.t.printStarts.start({
      printerId: mittens,
      target: { kind: 'version', versionId },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: luna,
      overrideBlock: true,
      power: 'wait',
    });
    expect((await get(runId)).loop).toMatchObject({ id: runId, pass: 1, auto: false });
    await farm.t.printStarts.cancel(runId, luna);
    await ended(runId);
  });

  it('rejects an object from the pass it was skipped in and from the later ones', async () => {
    await farm.t.database.db
      .insertInto('plate_version_objects')
      .values(
        ['handle_1', 'handle_2'].map((name, position) => ({
          version_id: versionId,
          position,
          name,
          outline: null,
          part_id: farm.handle,
        })),
      )
      .execute();
    sim.files.put(
      PATH,
      new TextEncoder().encode(
        'EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=10,10\nEXCLUDE_OBJECT_DEFINE NAME=handle_2 CENTER=20,20\n',
      ),
    );
    const id = await printing();
    await stands(0.85, 950);
    await stands(0.12, 1020);
    const second = await pass(id, 2);
    sim.setStatus({ exclude_object: { excluded_objects: ['handle_2'] } });
    await until('the list', async () => (await get(second.id)).excludedObjects?.length === 1);
    await stands(0.85, 1950);
    await stands(0.12, 2020);
    const third = await pass(id, 3);
    await stands(0.95, 3000);
    sim.finishPrint('complete');
    await ended(third.id);
    await farm.t.farm.clearPlates([mittens], { userId: null, via: 'web' });
    await until('the clear', async () => (await get(third.id)).settledAt !== null);
    expect((await loopOf(id)).map((run) => run.rejects)).toEqual([
      {},
      { [farm.handle]: 1 },
      { [farm.handle]: 1 },
    ]);
  });

  it('makes up for a pass that could not be written', async () => {
    const id = await printing();
    await stands(0.85, 950);
    const failed = vi
      .spyOn(farm.t.runs, 'nextPass')
      .mockRejectedValueOnce(new Error('No database'));
    await stands(0.12, 1020);
    await until('the failure', () => failed.mock.calls.length > 0);
    failed.mockRestore();
    await stands(0.2, 1100);
    expect((await pass(id, 2)).loop).toMatchObject({ markMm: 1020, markS: 102 });
    expect(await loopOf(id)).toHaveLength(2);
  });

  it('prints for nobody when the row decided for it is gone', async () => {
    const id = await printing();
    await stands(0.85, 950);
    farm.t.tracker.nextRow(mittens, id, { rowId: randomUUID(), orderId: null });
    await stands(0.12, 1020);
    expect(await pass(id, 2)).not.toHaveProperty('rowId');
  });

  it('is decided about while the printer can still be told to end it', async () => {
    // Pushes end the pass: from 0.79 of the file on nothing can end the loop.
    const pushes = { ...FIVE, filamentMm: 144_000, inner: [{ from: 0.8, to: 0.899 }] };
    const long = await version(pushes);
    await farm.t.database.db
      .updateTable('plate_versions')
      .set({ duration_s: 14_400 })
      .where('id', '=', long)
      .execute();
    sim.setFileMetadata(PATH, { estimated_time: 14_400 });
    // By a person: with auto starts off a loop of the scheduler's is told to end at once.
    const id = await printing({ versionId: long, startedVia: 'web' });
    // The first moves of a pass say nothing about its pace.
    await stands(0.13, 10);
    await until('the first pass', () => farm.t.farm.view(mittens)?.passes?.number === 1);
    expect(farm.t.tracker.ending(mittens)).toBeNull();
    await stands(0.75, 117_000);
    await until('the pass', () => farm.t.farm.view(mittens)?.passes?.number === 1);
    expect(farm.t.tracker.ending(mittens)).toBeNull();
    // Half an hour before the end of the pass, a minute and a half before the pushes.
    await stands(0.785, 123_300);
    await until('the rest', () => (farm.t.farm.view(mittens)?.passes?.progress ?? 0) > 0.85);
    expect(farm.t.farm.view(mittens)?.passes?.remainingS).toBeGreaterThan(1200);
    expect(await ending()).toMatchObject({ runId: id });
    sim.setFileMetadata(PATH, {});
  });

  it('ends with its last pass, which waits for the clear like any print', async () => {
    const id = await printing();
    const third = await twoPasses(id);
    await stands(0.95, 3000);
    sim.finishPrint('complete');
    await ended(third.id);
    expect(await get(third.id)).toMatchObject({ outcome: 'complete', settledAt: null });
    expect((await get(third.id)).printedS).toBeLessThan(102);
    await until('the plate', () => farm.t.farm.view(mittens)?.state === 'awaiting_clear');
  });

  it('cancelled in the third pass loses that pass only', async () => {
    const id = await printing();
    const third = await twoPasses(id);
    sim.finishPrint('cancelled');
    await ended(third.id);
    expect((await loopOf(id)).map((run) => [run.outcome, run.settledAt !== null])).toEqual([
      ['complete', true],
      ['complete', true],
      ['cancelled', false],
    ]);
  });

  it('goes on after a restart from the marks of its pass', async () => {
    const start = await farm.t.runs.create(firstPass());
    const loop = { id: start.id, pass: 2, markMm: 1020, markS: 102 };
    await farm.t.runs.setState(start.id, 'ended', farm.t.clock.now(), { outcome: 'complete' });
    const id = await printing({ loop });
    await stands(0.5, 1520);
    expect(await loopOf(start.id)).toHaveLength(2);
    await stands(0.12, 2040);
    const third = await pass(start.id, 3);
    expect(third.loop).toMatchObject({ markMm: 2040 });
    expect((await get(id)).printedS).toBe(102);
  });
});

describe('a file a person started for a row that is gone', { timeout: 20_000 }, () => {
  it('is still one for a row after a restart, so the farm ends it', async () => {
    const { own } = await farm.t.queues.forPrinter(mittens);
    const row = await farm.t.queues.addRow(
      own[0]?.id ?? '',
      { plateIds: [plateId], targets: { [farm.handle]: 40 }, rules: {} },
      { newAt: 1 },
    );
    const change = { startedVia: 'web' as const, rowId: row.id };
    const first = await farm.t.runs.create(firstPass(change));
    await farm.t.runs.setState(first.id, 'ended', farm.t.clock.now(), { outcome: 'complete' });
    // The farm ends the file as soon as it sees the pass; held back, so the pass can be read here.
    const end = vi.spyOn(farm.t.tracker, 'endLoop').mockImplementation(() => {});
    onTestFinished(() => end.mockRestore());
    // The pass after it found the row gone, and the manager restarted in it.
    await printing({ startedVia: 'web', loop: { id: first.id, pass: 2, markMm: 0, markS: 0 } });
    await stands(0.5, 500);
    await until('the pass', () => farm.t.farm.view(mittens)?.passes?.number === 2);
    expect(await ending()).toMatchObject({ rowId: null, forRow: true });
  });
});

describe('a plate whose code takes the parts off', { timeout: 20_000 }, () => {
  const clears = (clearsItself: boolean) => farm.t.plates.update(plateId, { clearsItself });
  afterEach(() => clears(false));

  it('leaves nobody anything to do once the file ends', async () => {
    await clears(true);
    const id = await printing();
    const third = await twoPasses(id);
    await stands(0.95, 3000);
    sim.finishPrint('complete');
    await until('the settle', async () => (await get(third.id)).settledAt !== null);
    expect(await get(third.id)).toMatchObject({ outcome: 'complete', rejects: {}, details: null });
    expect(farm.t.farm.view(mittens)?.state).toBe('idle');
  });

  it('counts when it is turned on during the print', async () => {
    const id = await printing();
    await stands(0.5, 500);
    const answer = await farm.t.app.inject({
      method: 'PATCH',
      url: `/api/plates/${plateId}`,
      payload: { clearsItself: true },
      cookies: { pb_session: session },
    });
    expect(answer.json()).toMatchObject({ clearsItself: true });
    await stands(0.95, 1000);
    sim.finishPrint('complete');
    await until('the settle', async () => (await get(id)).settledAt !== null);
    expect(farm.t.farm.view(mittens)?.state).toBe('idle');
  });

  it('is changed with a file only by someone who may change the plate', async () => {
    const { t } = farm;
    await t.accounts.createRole('linker', {
      labels: { en: 'Linker', uk: 'Прив’язує файли' },
      permissions: ['files.confirm'],
    });
    await t.createUser('socks', 'socks-and-paws', ['linker']);
    const linker = await t.login('socks', 'socks-and-paws');
    const confirm = (clearsItself: boolean) =>
      t.app.inject({
        method: 'POST',
        url: '/api/uploads/00000000-0000-4000-8000-000000000404/confirm',
        payload: {
          profileId: farm.catTower,
          plate: { id: plateId },
          objects: [{ object: '', partId: farm.handle, count: 4 }],
          slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 3, feed: 'tool' }],
          durationS: 100,
          bedTempC: 60,
          clearsItself,
        },
        cookies: { pb_session: linker },
      });
    const refused = await confirm(true);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'missing_permission' });
    // What the plate says already is no change: the request goes on to look for the file.
    expect((await confirm(false)).statusCode).toBe(404);
  });

  it('waits for a person when nobody can tell how the print ended', async () => {
    await clears(true);
    const { clock } = farm.t;
    const run = await farm.t.runs.create(firstPass({ state: 'printing' }));
    sim.setKlippy('disconnected');
    const klippy = () => farm.t.farm.view(mittens)?.snapshot.klippy;
    await until('Klipper gone', () => klippy() !== 'ready');
    const startedAt = clock.now();
    clock.advance(600_000);
    sim.addHistoryJob({
      filename: PATH,
      status: 'purring' as SimJobStatus,
      startedAt,
      endedAt: clock.now(),
      printedS: 300,
      filamentMm: 3000,
    });
    sim.setKlippy('ready');
    await until('Klipper back', () => klippy() === 'ready');
    await farm.t.reconciler.reconcile(mittens);
    await ended(run.id);
    const last = (await loopOf(run.id)).at(-1);
    expect(last).toMatchObject({
      outcome: 'complete',
      printedS: null,
      details: 'needs_details',
      loop: { pass: 3 },
    });
  });

  it('still waits for a person after a cancelled print', async () => {
    await clears(true);
    const id = await printing();
    await stands(0.5, 500);
    sim.finishPrint('cancelled');
    await ended(id);
    expect((await get(id)).settledAt).toBeNull();
    expect(farm.t.farm.view(mittens)?.state).not.toBe('idle');
  });
});

describe('the start dialog', { timeout: 20_000 }, () => {
  it('hears how often the file prints the plate', async () => {
    const answer = await farm.t.app.inject({
      method: 'GET',
      url: `/api/printers/${mittens}/start-preview?versionId=${versionId}`,
      cookies: { pb_session: session },
    });
    expect(answer.json()).toMatchObject({ repeats: { passes: 5 } });
  });
});

describe('passes that end while the printer is out of reach', { timeout: 20_000 }, () => {
  const klippy = () => farm.t.farm.view(mittens)?.snapshot.klippy;
  async function away(): Promise<void> {
    sim.setKlippy('disconnected');
    await until('Klipper gone', () => klippy() !== 'ready');
  }
  async function back(): Promise<void> {
    sim.setKlippy('ready');
    await until('Klipper back', () => klippy() === 'ready');
    await farm.t.reconciler.reconcile(mittens);
  }

  it('are counted from the filament of a print that goes on', async () => {
    const id = await printing();
    await stands(0.3, 250);
    await away();
    sim.setStatus({
      virtual_sdcard: { progress: 0.5 },
      print_stats: { filament_used: 2500, print_duration: 250 },
    });
    await back();
    const third = await pass(id, 3);
    expect(third.loop).toMatchObject({ markMm: 2000, markS: 200 });
    expect((await loopOf(id)).slice(0, 2)).toMatchObject([
      { outcome: 'complete', printedS: 100, details: 'check_rejects' },
      { outcome: 'complete', printedS: 100, details: 'check_rejects' },
    ]);
  });

  it('are none when it comes back within the same pass', async () => {
    const id = await printing();
    await stands(0.3, 250);
    await away();
    sim.setStatus({
      virtual_sdcard: { progress: 0.7 },
      print_stats: { filament_used: 750, print_duration: 75 },
    });
    await back();
    await stands(0.75, 800);
    expect(await loopOf(id)).toHaveLength(1);
  });

  it('are not guessed from another print that took its place', async () => {
    const id = await printing();
    await stands(0.3, 250);
    await away();
    sim.setStatus({
      virtual_sdcard: { progress: 0.5 },
      print_stats: { filename: 'Laser mouse.gcode', filament_used: 4000, print_duration: 400 },
    });
    await back();
    await ended(id);
    expect(await loopOf(id)).toMatchObject([{ outcome: 'error', printedS: null }]);
  });

  it.each([
    ['cancelled', 2100, ['complete', 'complete', 'cancelled']],
    ['completed', 5010, ['complete', 'complete', 'complete', 'complete', 'complete']],
  ] as const)(
    'are counted from the history when the print was %s meanwhile',
    async (status, filamentMm, outcomes) => {
      const { clock } = farm.t;
      const run = await farm.t.runs.create(firstPass({ state: 'printing' }));
      await away();
      const from = clock.now();
      clock.advance(600_000);
      sim.addHistoryJob({
        filename: PATH,
        status,
        startedAt: from,
        endedAt: clock.now(),
        printedS: filamentMm / 10,
        filamentMm,
      });
      await back();
      await ended(run.id);
      const passes = await loopOf(run.id);
      expect(passes.map((one) => one.outcome)).toEqual(outcomes);
      expect(passes[0]).toMatchObject({ details: 'check_rejects' });
      expect(new Set(passes.map((one) => one.jobId)).size).toBe(1);
      // Its job is known now: another look adds nothing.
      await farm.t.reconciler.reconcile(mittens);
      expect((await farm.t.runs.list({ printerId: mittens, limit: 1 }))[0]?.id).toBe(
        passes.at(-1)?.id,
      );
      expect(await loopOf(run.id)).toHaveLength(outcomes.length);
    },
  );

  it('are found in the history when the manager did not know the print at all', async () => {
    const { clock } = farm.t;
    await record(versionId);
    clock.advance(600_000);
    await away();
    const from = clock.now();
    clock.advance(600_000);
    sim.addHistoryJob({
      filename: PATH,
      status: 'completed',
      startedAt: from,
      endedAt: clock.now(),
      printedS: 500,
      filamentMm: 5000,
    });
    await back();
    const last = (await farm.t.runs.list({ printerId: mittens, limit: 1 }))[0];
    expect(last?.loop).toMatchObject({ pass: 5, markMm: 4000, markS: 400 });
    expect(await loopOf(last?.loop?.id ?? '')).toMatchObject(
      Array.from({ length: 5 }, () => ({ outcome: 'complete', printedS: 100 })),
    );
  });
});

async function record(id: string): Promise<void> {
  const entries = await farm.t.farm.adapter(mittens)?.gcodeDirectory?.('');
  const entry = entries?.find((candidate) => candidate.path === PATH);
  if (entry === undefined) throw new Error('The file is not listed');
  await farm.t.printerFiles.record(
    mittens,
    {
      path: PATH,
      versionId: id,
      plateId,
      sha256: 'a'.repeat(64),
      sizeBytes: entry.sizeBytes,
      modifiedAt: entry.modifiedAt,
      origin: 'uploaded',
    },
    farm.t.clock.now(),
  );
}

describe('such a print the manager did not start', { timeout: 20_000 }, () => {
  async function found(): Promise<PrintRun> {
    farm.t.clock.advance(1000);
    sim.startPrint(PATH);
    await until('a run', async () => (await farm.t.runs.open(mittens)) !== null);
    const run = await farm.t.runs.open(mittens);
    if (run === null) throw new Error('No run');
    return run;
  }

  it('is a print for each pass too, with no row', async () => {
    await record(versionId);
    const first = await found();
    expect(first).toMatchObject({
      source: 'printer',
      yields: { [farm.handle]: 4 },
      loop: { id: first.id, pass: 1, auto: false },
    });
    await stands(0.85, 950);
    await stands(0.12, 1020);
    expect(await pass(first.id, 2)).not.toHaveProperty('rowId');
  });

  it('matched to its plate while it prints counts the passes it has made', async () => {
    await farm.t.printerFiles.forget(mittens, PATH);
    sim.files.put(PATH, new Uint8Array(9));
    const run = await found();
    expect(run).toMatchObject({ source: 'external' });
    await stands(0.5, 1500);
    await outcomes().bind(run.id, { versionId });
    await stands(0.55, 1560);
    await pass(run.id, 2);
    expect(await get(run.id)).toMatchObject({
      outcome: 'complete',
      allocation: [{ partId: farm.handle, count: 4 }],
    });
  });
});

describe('the end of such a print', { timeout: 20_000 }, () => {
  const passes = () => farm.t.farm.view(mittens)?.passes;

  it('is shown for the pass and for all of them when a person started it', async () => {
    const id = await printing({ startedVia: 'web' });
    await stands(0.5, 500);
    await until('the first pass', () => passes()?.number === 1);
    expect(passes()).toMatchObject({ planned: 5, progress: 0.5 });
    await stands(0.12, 1020);
    const second = await pass(id, 2);
    await until('the second pass', () => passes()?.number === 2);
    const view = farm.t.farm.view(mittens);
    expect(view?.remainingS).toBeGreaterThan(view?.passes?.remainingS ?? Number.NaN);
    sim.finishPrint('cancelled');
    await ended(second.id);
    await until('no passes', () => passes() === null);
  });

  it('is unknown for all of them in a file without an end, until something says how many', async () => {
    const endless = await version({ ...FIVE, passes: null });
    const id = await printing({ startedVia: 'web', versionId: endless });
    await stands(0.3, 1000);
    await until('the pass', () => passes()?.planned === null);
    expect(farm.t.farm.view(mittens)).toMatchObject({ remainingS: null, endsAt: null });
    expect(passes()?.remainingS).toBeGreaterThan(0);
    farm.t.tracker.notePassesPlanned(mittens, id, 3);
    await until('the plan', () => passes()?.planned === 3);
    expect(farm.t.farm.view(mittens)?.remainingS).toBeGreaterThan(0);
  });
});
