import { type PrintRun, serviceFileName } from '@plastic-barrel/core';
import type { NewRun } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim, type SimJobStatus } from '@plastic-barrel/moonraker-sim';

type SimSpoolman = NonNullable<Parameters<typeof MoonrakerSim.start>[0]>['spoolman'];

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let seeded: SeededCatalog;
let versionId: string;
let sha256: string;
const sims: MoonrakerSim[] = [];

const PATH = 'Cat Café/Wand handles x4 v1.gcode';
const OTHER = 'Laser mouse.gcode';
const HOUR = 3_600_000;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * A printer on a simulator of its own whose clock is the manager's, ready and idle. `files` lie on
 * the printer before the manager first sees it, so its first sync of the service files finds them.
 */
async function newPrinter(
  name: string,
  options: { history?: boolean; spoolman?: NonNullable<SimSpoolman> } = {},
  files: string[] = [],
): Promise<{ id: string; sim: MoonrakerSim }> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key', ...options });
  sims.push(sim);
  sim.setTime(t.clock.now());
  for (const path of [PATH, OTHER, ...files]) sim.files.put(path, new Uint8Array(4));
  const printer = await t.printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  await t.farm.reload(printer.id);
  await until(`${name} ready`, () => t.farm.view(printer.id)?.snapshot.klippy === 'ready');
  await t.farm.clearNeedsCheck([printer.id], { userId: null, via: 'web' });
  return { id: printer.id, sim };
}

const klippy = (id: string) => t.farm.view(id)?.snapshot.klippy;

/** The manager loses sight of the printer. */
async function leave(id: string, sim: MoonrakerSim): Promise<void> {
  sim.setKlippy('disconnected');
  await until('Klipper gone', () => klippy(id) !== 'ready');
}

/** The printer is back; the reconciliation has run when this answers. */
async function returnTo(id: string, sim: MoonrakerSim): Promise<void> {
  sim.setKlippy('ready');
  await until('Klipper back', () => klippy(id) === 'ready');
  await t.reconciler.reconcile(id);
}

const at = (ms: number) => new Date(t.clock.now().getTime() + ms);

/** A job in the printer's history, and what the printer shows once it is over. */
function job(
  sim: MoonrakerSim,
  filename: string,
  status: SimJobStatus,
  startMs: number,
  endMs: number | null,
  printedS?: number,
): void {
  sim.addHistoryJob({
    filename,
    status,
    startedAt: at(startMs),
    endedAt: endMs === null ? null : at(endMs),
    ...(printedS === undefined ? {} : { printedS }),
  });
}

function shows(sim: MoonrakerSim, filename: string | null, state: string): void {
  sim.setStatus({
    print_stats: { state, filename: filename ?? '' },
    virtual_sdcard: { is_active: state === 'printing' },
  });
}

async function batch(): Promise<{ orderId: string; batchId: string }> {
  const created = await t.orders.create(
    {
      name: `Cat wands ${Math.random()}`,
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 4 },
      batchSize: 4,
      parts: [],
    },
    { userId: null },
  );
  return { orderId: created.order.id, batchId: created.order.batches[0]?.id ?? '' };
}

async function goodIn(batchId: string): Promise<number> {
  const lots = await t.stock.lots({ batchId });
  return lots.reduce((sum, lot) => sum + lot.count, 0);
}

function newRun(printerId: string, change: Partial<NewRun> = {}): NewRun {
  return {
    printerId,
    printerName: 'Mittens',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'printing',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
    ...change,
  };
}

/** A run of four handles for the batch, printing since now. */
async function runFor(printerId: string, change: Partial<NewRun> = {}) {
  const { orderId, batchId } = await batch();
  const run = await t.runs.create(
    newRun(printerId, {
      allocation: [{ orderId, batchId, partId: seeded.parts.handle, count: 4 }],
      ...change,
    }),
  );
  return { run, batchId };
}

const runsOf = (printerId: string) => t.runs.list({ printerId, limit: 100 });
const get = async (id: string): Promise<PrintRun> => {
  const run = await t.runs.get(id);
  if (run === null) throw new Error('No run');
  return run;
};

/** Records the printer's file at PATH as the version, as an upload through the manager would. */
async function recordPath(printerId: string): Promise<void> {
  const entries = await t.farm.adapter(printerId)?.gcodeDirectory?.('Cat Café');
  const entry = entries?.find((candidate) => candidate.path === PATH);
  if (entry === undefined) throw new Error('The file is not listed');
  await t.printerFiles.record(
    printerId,
    {
      path: PATH,
      versionId,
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
  t = await createTestApp();
  seeded = await seedCatalog(t.database.db, t.files);
  const version = await t.database.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.handles)
    .executeTakeFirstOrThrow();
  versionId = version.id;
  sha256 = (await t.plateFiles.files(versionId)).marked ?? 'a'.repeat(64);
}, 30_000);

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('reconciling runs with the printer’s history', { timeout: 20_000 }, () => {
  it('a run that ended while the manager was away closes with its outcome and end time', async () => {
    const { id, sim } = await newPrinter('Mittens');
    await leave(id, sim);
    const { run } = await runFor(id);
    job(sim, PATH, 'completed', 30_000, HOUR, 3240);
    shows(sim, PATH, 'complete');

    await returnTo(id, sim);

    const closed = await get(run.id);
    expect(closed).toMatchObject({
      state: 'ended',
      outcome: 'complete',
      settledAt: null,
      printedS: 3240,
    });
    expect(closed.reachedAt.ended).toEqual(at(HOUR));
    expect(closed.jobId).not.toBeNull();
    expect(closed.details).toBeNull();
    expect((await t.runs.waitingRun(id))?.id).toBe(run.id);
    // The history never latches a check; only the live state does.
    expect(t.farm.view(id)?.needsCheck ?? null).toBeNull();
  });

  it('a printer coming back reconciles by itself, before its live state ends the run', async () => {
    const { id, sim } = await newPrinter('Maple');
    await leave(id, sim);
    const { run } = await runFor(id);
    job(sim, PATH, 'klippy_shutdown', 30_000, HOUR, 3000);
    shows(sim, PATH, 'complete');

    sim.setKlippy('ready');

    await until('the run to end', async () => (await get(run.id)).state === 'ended');
    // The live state alone would have said complete, at the moment it was seen.
    expect(await get(run.id)).toMatchObject({
      outcome: 'error',
      jobId: expect.any(String),
      printedS: null,
    });
    expect((await get(run.id)).reachedAt.ended).toEqual(at(HOUR));
  });

  it('the last job’s plate waits for a clear, and lands its parts then', async () => {
    const { id, sim } = await newPrinter('Whiskers');
    await leave(id, sim);
    const { run, batchId } = await runFor(id);
    job(sim, PATH, 'completed', 30_000, HOUR);
    shows(sim, PATH, 'complete');
    await returnTo(id, sim);
    expect(await goodIn(batchId)).toBe(0);

    await t.hooks.plateCleared.promise({
      printers: [{ id, outcome: 'good' }],
      by: null,
      via: 'printer',
    });

    await until('the parts', async () => (await get(run.id)).settledAt !== null);
    expect(await goodIn(batchId)).toBe(4);
    expect((await get(run.id)).details).toBeNull();
  });

  it('two jobs in a row settle the first with check_rejects and its parts landed', async () => {
    const { id, sim } = await newPrinter('Luna');
    await leave(id, sim);
    const { run, batchId } = await runFor(id);
    job(sim, PATH, 'completed', 30_000, HOUR);
    job(sim, OTHER, 'completed', 2 * HOUR, 3 * HOUR);
    shows(sim, OTHER, 'complete');
    const adopted: string[] = [];
    t.hooks.externalPrintAdopted.tap(`two-jobs-${id}`, ({ runId, printerId }) => {
      if (printerId === id) adopted.push(runId);
    });

    await returnTo(id, sim);

    const first = await get(run.id);
    expect(first).toMatchObject({ state: 'ended', outcome: 'complete', details: 'check_rejects' });
    expect(first.settledAt).not.toBeNull();
    expect(await goodIn(batchId)).toBe(4);
    // The second job is a run the manager never saw; its plate waits.
    const waiting = await t.runs.waitingRun(id);
    expect(waiting).toMatchObject({
      source: 'external',
      path: OTHER,
      state: 'ended',
      outcome: 'complete',
      settledAt: null,
    });
    expect(waiting?.createdAt).toEqual(at(2 * HOUR));
    expect(waiting?.reachedAt.ended).toEqual(at(3 * HOUR));
    expect(adopted).toEqual([waiting?.id]);
  });

  it('a second reconciliation finds nothing new', async () => {
    const { id, sim } = await newPrinter('Socks');
    await leave(id, sim);
    const { batchId } = await runFor(id);
    job(sim, PATH, 'completed', 30_000, HOUR);
    job(sim, OTHER, 'completed', 2 * HOUR, 3 * HOUR);
    shows(sim, OTHER, 'complete');
    await returnTo(id, sim);
    const before = await runsOf(id);

    await t.reconciler.reconcile(id);

    expect(await runsOf(id)).toEqual(before);
    expect(await goodIn(batchId)).toBe(4);
  });

  describe('a job the manager never saw', () => {
    async function previous(id: string): Promise<void> {
      // A run that ended before the printer went away, which is where the history is read from.
      await t.runs.create(
        newRun(id, {
          at: at(-HOUR),
          allocation: [],
          ended: { outcome: 'complete', at: at(-HOUR / 2) },
        }),
      );
    }

    it('is a printer run when its file is recorded', async () => {
      const { id, sim } = await newPrinter('Pumpkin');
      await previous(id);
      const entries = await t.farm.adapter(id)?.gcodeDirectory?.('Cat Café');
      const entry = entries?.find((candidate) => candidate.path === PATH);
      if (entry === undefined) throw new Error('The file is not listed');
      await t.printerFiles.record(
        id,
        {
          path: PATH,
          versionId,
          plateId: seeded.plates.handles,
          sha256,
          sizeBytes: entry.sizeBytes,
          modifiedAt: entry.modifiedAt,
          origin: 'uploaded',
        },
        t.clock.now(),
      );
      await leave(id, sim);
      job(sim, PATH, 'completed', 30_000, HOUR, 3300);
      shows(sim, PATH, 'complete');
      const adopted: string[] = [];
      t.hooks.externalPrintAdopted.tap(`recorded-${id}`, ({ runId, printerId }) => {
        if (printerId === id) adopted.push(runId);
      });

      await returnTo(id, sim);

      const waiting = await t.runs.waitingRun(id);
      expect(waiting).toMatchObject({
        source: 'printer',
        versionId,
        path: PATH,
        startedBy: null,
        state: 'ended',
        outcome: 'complete',
        printedS: 3300,
      });
      expect(adopted).toEqual([waiting?.id]);
    });

    it('is an external run when the manager knows no file of that name', async () => {
      const { id, sim } = await newPrinter('Ginger');
      await previous(id);
      await leave(id, sim);
      job(sim, OTHER, 'cancelled', 30_000, HOUR);
      shows(sim, OTHER, 'cancelled');

      await returnTo(id, sim);

      const waiting = await t.runs.waitingRun(id);
      expect(waiting).toMatchObject({
        source: 'external',
        versionId: null,
        path: OTHER,
        outcome: 'cancelled',
      });
    });

    it('is left to the live check while it still runs', async () => {
      const { id, sim } = await newPrinter('Tiger');
      await previous(id);
      await leave(id, sim);
      job(sim, OTHER, 'in_progress', 30_000, null);
      shows(sim, OTHER, 'printing');

      await returnTo(id, sim);

      // The tracker adopts what the printer shows now, once.
      await until('the live run', async () => (await t.runs.open(id)) !== null);
      expect(await runsOf(id)).toHaveLength(2);
    });
  });

  describe('interrupted', () => {
    it('is not a failure: the run goes on while the printer still prints the file', async () => {
      const { id, sim } = await newPrinter('Bella');
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, 'interrupted', 30_000, 40_000);
      shows(sim, PATH, 'printing');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ state: 'printing', outcome: null });
      // The printer's own state ends it, as it does any run.
      sim.setStatus({ print_stats: { state: 'complete' }, virtual_sdcard: { is_active: false } });
      await until('the end', async () => (await get(run.id)).state === 'ended');
      expect((await get(run.id)).outcome).toBe('complete');
    });

    it('followed by another job, the run waits for numbers and nothing lands or is lost', async () => {
      const { id, sim } = await newPrinter('Oliver');
      await leave(id, sim);
      const { run, batchId } = await runFor(id);
      job(sim, PATH, 'interrupted', 30_000, 40_000);
      job(sim, OTHER, 'completed', 2 * HOUR, 3 * HOUR);
      shows(sim, OTHER, 'complete');

      await returnTo(id, sim);

      const waiting = await get(run.id);
      expect(waiting).toMatchObject({
        state: 'ended',
        outcome: 'complete',
        details: 'needs_details',
      });
      expect(waiting.settledAt).not.toBeNull();
      expect(waiting.outcome).not.toBe('error');
      expect(await goodIn(batchId)).toBe(0);
    });
  });

  describe('failures', () => {
    it('klippy_shutdown ends the run as error and lands nothing', async () => {
      const { id, sim } = await newPrinter('Misty');
      await leave(id, sim);
      const { run, batchId } = await runFor(id);
      job(sim, PATH, 'klippy_shutdown', 30_000, HOUR);
      shows(sim, PATH, 'error');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({
        state: 'ended',
        outcome: 'error',
        reason: 'Klipper shut down during the print',
      });
      await t.hooks.plateCleared.promise({
        printers: [{ id, outcome: 'good' }],
        by: null,
        via: 'printer',
      });
      await until('the settle', async () => (await get(run.id)).settledAt !== null);
      expect(await goodIn(batchId)).toBe(0);
    });

    it.each([
      ['klippy_disconnect', 'Klipper disconnected during the print'],
      ['server_exit', 'Moonraker exited during the print'],
      ['error', 'the printer reported an error'],
    ] as const)('%s is a failure too', async (status, reason) => {
      const { id, sim } = await newPrinter(`Failure ${status}`);
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, status, 30_000, HOUR);
      shows(sim, PATH, 'error');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ state: 'ended', outcome: 'error', reason });
    });

    it('a status nobody knows ends the run settled and waiting for numbers', async () => {
      const { id, sim } = await newPrinter('Smokey');
      await leave(id, sim);
      const { run, batchId } = await runFor(id);
      job(sim, PATH, 'purring' as SimJobStatus, 30_000, HOUR);
      shows(sim, PATH, 'complete');

      await returnTo(id, sim);

      const waiting = await get(run.id);
      expect(waiting).toMatchObject({
        state: 'ended',
        outcome: 'complete',
        details: 'needs_details',
      });
      expect(waiting.settledAt).not.toBeNull();
      expect(waiting.reachedAt.ended).toEqual(at(HOUR));
      expect(await goodIn(batchId)).toBe(0);
    });

    it('a cancelled job cancels the run', async () => {
      const { id, sim } = await newPrinter('Salem');
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, 'cancelled', 30_000, 600_000);
      shows(sim, PATH, 'cancelled');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ state: 'ended', outcome: 'cancelled' });
    });
  });

  describe('exclusions', () => {
    it('a run whose list the next start may have reset gets check_rejects, even as the last job', async () => {
      const { id, sim } = await newPrinter('Cleo');
      await leave(id, sim);
      const { run, batchId } = await runFor(id);
      job(sim, PATH, 'completed', 30_000, HOUR);
      // The printer shows no job any more, so the objects it skipped cannot be read.
      shows(sim, null, 'standby');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ outcome: 'complete', details: 'check_rejects' });
      expect((await get(run.id)).settledAt).toBeNull();
      // A plain clear lands the parts and keeps the mark for a person to check.
      await t.hooks.plateCleared.promise({
        printers: [{ id, outcome: 'good' }],
        by: null,
        via: 'printer',
      });
      await until('the parts', async () => (await get(run.id)).settledAt !== null);
      expect(await goodIn(batchId)).toBe(4);
      expect((await get(run.id)).details).toBe('check_rejects');
    });

    it('a person’s numbers at the clear take the mark away', async () => {
      const { id, sim } = await newPrinter('Chester');
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, 'completed', 30_000, HOUR);
      shows(sim, null, 'standby');
      await returnTo(id, sim);

      await t.hooks.plateCleared.promise({
        printers: [{ id, outcome: { rejects: { [seeded.parts.handle]: 1 } }, runId: run.id }],
        by: null,
        via: 'printer',
      });

      await until('the settle', async () => (await get(run.id)).settledAt !== null);
      expect(await get(run.id)).toMatchObject({
        details: null,
        rejects: { [seeded.parts.handle]: 1 },
      });
    });

    it('a list the printer still holds needs no mark', async () => {
      const { id, sim } = await newPrinter('Tom');
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, 'completed', 30_000, HOUR);
      shows(sim, PATH, 'complete');
      sim.setStatus({ exclude_object: { excluded_objects: ['HANDLE_2'] } });

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ details: null, excludedObjects: ['HANDLE_2'] });
    });
  });

  describe('a printer that needs a check', () => {
    it('keeps its latch through a reconciliation', async () => {
      const { id, sim } = await newPrinter('Nala');
      sim.setKlippy('shutdown', 'Shutdown due to webhooks request');
      await until('the latch', () => t.farm.view(id)?.needsCheck != null);
      const latch = t.farm.view(id)?.needsCheck;
      const { run } = await runFor(id);
      job(sim, PATH, 'klippy_shutdown', 30_000, HOUR);
      shows(sim, PATH, 'error');

      await returnTo(id, sim);

      expect((await get(run.id)).state).toBe('ended');
      expect(t.farm.view(id)?.needsCheck).toEqual(latch);
    });
  });

  describe('service files', () => {
    it('jobs of service files in the history are not runs', async () => {
      const { id, sim } = await newPrinter('Pepper');
      await t.runs.create(
        newRun(id, { at: at(-HOUR), allocation: [], ended: { outcome: 'complete', at: at(-1) } }),
      );
      await leave(id, sim);
      job(sim, serviceFileName('cleared', 'en'), 'completed', 30_000, 31_000);
      job(sim, serviceFileName('spool_replaced', 'uk'), 'completed', 60_000, 61_000);
      shows(sim, serviceFileName('cleared', 'en'), 'complete');

      await returnTo(id, sim);

      expect(await runsOf(id)).toHaveLength(1);
    });

    it('a person’s own file named like a service file is a print', async () => {
      const name = serviceFileName('spool_replaced', 'en');
      // The file is there before the printer comes online: put later, it would race the sync of
      // the service files that coming online starts, which may list the folder without it and
      // put the service file in its place.
      const { id, sim } = await newPrinter('Pudding', {}, [name]);
      await t.runs.create(
        newRun(id, { at: at(-HOUR), allocation: [], ended: { outcome: 'complete', at: at(-1) } }),
      );
      const entry = (await t.farm.adapter(id)?.gcodeDirectory?.(''))?.find(
        (candidate) => candidate.path === name,
      );
      if (entry === undefined) throw new Error('The file is not listed');
      // A plate's file that happens to carry the name: recorded as a print's, not as a service file.
      await t.printerFiles.record(
        id,
        {
          path: name,
          versionId,
          plateId: seeded.plates.handles,
          sha256,
          sizeBytes: entry.sizeBytes,
          modifiedAt: entry.modifiedAt,
          origin: 'uploaded',
        },
        t.clock.now(),
      );
      await t.serviceFiles.sync(id);
      await leave(id, sim);
      job(sim, name, 'completed', 30_000, HOUR);
      shows(sim, name, 'complete');

      await returnTo(id, sim);

      expect(await t.runs.waitingRun(id)).toMatchObject({ source: 'printer', path: name });
    });

    it('a missed end followed by a service file job closes the run', async () => {
      const { id, sim } = await newPrinter('Daisy');
      await recordPath(id);
      sim.startPrint(PATH);
      await until('the run', async () => (await t.runs.open(id)) !== null);
      const seen = await t.runs.open(id);
      await until('the job id', async () => (await t.runs.open(id))?.jobId != null);
      await leave(id, sim);
      sim.tick(600);
      sim.finishPrint('complete');
      // The service file ran while the manager was away.
      const service = serviceFileName('cleared', 'en');
      sim.addHistoryJob({
        filename: service,
        status: 'completed',
        startedAt: at(900_000),
        endedAt: at(901_000),
      });
      shows(sim, service, 'complete');

      await returnTo(id, sim);

      expect(await t.runs.open(id)).toBeNull();
      // The service job came after the print, so the printer's list of skipped objects is not the
      // print's any more: a person checks the rejects.
      expect(await get(seen?.id ?? '')).toMatchObject({
        source: 'printer',
        state: 'ended',
        outcome: 'complete',
        details: 'check_rejects',
        settledAt: null,
      });
      // What the farm still shows of the print is no new print.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await runsOf(id)).toHaveLength(1);
    });
  });

  describe('fix round 1', () => {
    it('a drop in the middle of a print, after many prints, adopts no job twice', async () => {
      const { id, sim } = await newPrinter('Fluffy');
      for (let i = 0; i < 25; i++) {
        const start = i * 600_000;
        job(sim, PATH, 'completed', start, start + 300_000);
        await t.runs.create(
          newRun(id, {
            at: at(start),
            ended: { outcome: 'complete', at: at(start + 300_000) },
          }),
        );
      }
      // The manager sees a later print start, and then loses the printer in its middle.
      t.clock.advance(6 * HOUR);
      sim.setTime(t.clock.now());
      sim.startPrint(PATH);
      await until('the run', async () => (await t.runs.open(id)) !== null);
      await until('the job id', async () => (await t.runs.open(id))?.jobId != null);
      const adopted: string[] = [];
      t.hooks.externalPrintAdopted.tap(`twice-${id}`, ({ runId, printerId }) => {
        if (printerId === id) adopted.push(runId);
      });

      await leave(id, sim);
      await returnTo(id, sim);
      await leave(id, sim);
      await returnTo(id, sim);

      expect(adopted).toEqual([]);
      expect(await runsOf(id)).toHaveLength(26);
    });

    it('a real job followed only by a service file job ends, and its plate waits for a clear', async () => {
      const { id, sim } = await newPrinter('Pixel');
      await leave(id, sim);
      const { run, batchId } = await runFor(id);
      // Moonraker restarted in the middle of the print; Klipper finished it; "Cleared" ran after.
      job(sim, PATH, 'interrupted', 30_000, 40_000);
      const service = serviceFileName('cleared', 'en');
      job(sim, service, 'completed', 2 * HOUR, 2 * HOUR + 1000);
      shows(sim, service, 'complete');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({
        state: 'ended',
        outcome: 'complete',
        details: 'check_rejects',
        settledAt: null,
      });
      expect((await t.runs.waitingRun(id))?.id).toBe(run.id);
      expect(await goodIn(batchId)).toBe(0);
    });

    it('a history that cannot be read does not let the live state end the run', async () => {
      const { id, sim } = await newPrinter('Sprout');
      await leave(id, sim);
      const { run } = await runFor(id);
      job(sim, PATH, 'klippy_shutdown', 30_000, HOUR);
      shows(sim, PATH, 'complete');
      const adapter = t.farm.adapter(id);
      if (adapter === null) throw new Error('No adapter');
      const real = adapter.jobsSince?.bind(adapter);
      if (real === undefined) throw new Error('No history');
      adapter.jobsSince = () => Promise.reject(new Error('Moonraker is slow'));

      sim.setKlippy('ready');
      await until('Klipper back', () => klippy(id) === 'ready');
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await get(run.id)).state).toBe('printing');

      // The next snapshot, a little later, tries again and ends it as the history says.
      adapter.jobsSince = real;
      t.clock.advance(30_000);
      sim.setStatus({ print_stats: { print_duration: 7 } });
      await until('the run to end', async () => (await get(run.id)).state === 'ended');
      expect(await get(run.id)).toMatchObject({ outcome: 'error' });
    });

    describe('a history that keeps failing', () => {
      async function failing(name: string) {
        const { id, sim } = await newPrinter(name);
        await leave(id, sim);
        const { run } = await runFor(id);
        job(sim, PATH, 'completed', 30_000, HOUR);
        shows(sim, PATH, 'complete');
        const adapter = t.farm.adapter(id);
        if (adapter === null) throw new Error('No adapter');
        adapter.jobsSince = () => Promise.reject(new Error('Moonraker is slow'));
        sim.setKlippy('ready');
        await until('Klipper back', () => klippy(id) === 'ready');
        await new Promise((resolve) => setTimeout(resolve, 100));
        let duration = 0;
        /** The Clock moves on and the printer sends another snapshot, which tries the history again. */
        const later = async (ms: number) => {
          t.clock.advance(ms);
          duration += 1;
          sim.setStatus({ print_stats: { print_duration: duration } });
          await new Promise((resolve) => setTimeout(resolve, 150));
        };
        return { run, later };
      }

      it('is given up on after five minutes: the live state ends the run and a person checks', async () => {
        const { run, later } = await failing('Waffle');
        await later(60_000);
        expect((await get(run.id)).state).toBe('printing');

        await later(5 * 60_000);

        await until('the run to end', async () => (await get(run.id)).state === 'ended');
        expect(await get(run.id)).toMatchObject({
          outcome: 'complete',
          details: 'check_rejects',
          settledAt: null,
        });
      });

      it('is waited for during the first minutes', async () => {
        const { run, later } = await failing('Pancake');
        await later(60_000);
        await later(60_000);
        expect((await get(run.id)).state).toBe('printing');
      });
    });

    describe('a printer that does not answer its history request', () => {
      const asked = (sim: MoonrakerSim) =>
        sim.received.filter(({ method }) => method === 'server.history.list').length;

      /** The printer comes back but leaves `server.history.list` unanswered, so the request times out. */
      async function silent(name: string) {
        const { id, sim } = await newPrinter(name);
        await leave(id, sim);
        const { run } = await runFor(id);
        job(sim, PATH, 'completed', 30_000, HOUR, 3240);
        shows(sim, PATH, 'complete');
        sim.ignore('server.history.list');
        const warn = vi.spyOn(t.app.log, 'warn');
        const info = vi.spyOn(t.app.log, 'info');
        sim.setKlippy('ready');
        await until('the first try to fail', () =>
          warn.mock.calls.some(([, message]) => String(message).includes(name)),
        );
        let duration = 0;
        /** The Clock moves on and the printer sends another snapshot. */
        const later = async (ms: number) => {
          t.clock.advance(ms);
          duration += 1;
          sim.setStatus({ print_stats: { print_duration: duration } });
          await new Promise((resolve) => setTimeout(resolve, 150));
        };
        const said = (spy: typeof warn) =>
          spy.mock.calls.filter(([, message]) => String(message).includes(name));
        return { id, sim, run, later, warnings: () => said(warn), infos: () => said(info) };
      }

      afterEach(() => vi.restoreAllMocks());

      it('is reconciled from the history once the printer answers on a later try', async () => {
        const { sim, run, later, warnings, infos } = await silent('Brioche');
        expect((await get(run.id)).state).toBe('printing');
        const [details, message] = warnings()[0] ?? [];
        expect(message).toContain('Could not reconcile printer Brioche with its history');
        expect(details).toMatchObject({ attempts: 1, err: expect.any(Error) });

        sim.unignore('server.history.list');
        await later(10_000);

        // The tracker writes the note once the pass is over, a moment after it ends the run.
        await until('the pass to succeed', () =>
          infos().some(([, message]) =>
            String(message).includes('Reconciled printer Brioche with its history'),
          ),
        );
        // The history's print time, not the live 1 s: the job closed the run.
        expect(await get(run.id)).toMatchObject({
          state: 'ended',
          outcome: 'complete',
          printedS: 3240,
        });
      });

      it('that never answers is warned about once, tried again, and left while it is away', async () => {
        const { id, sim, run, later, warnings } = await silent('Crumpet');
        const first = asked(sim);
        await later(10_000);
        await until('a second try', () => asked(sim) > first);
        // The adapter in tests gives up on a request after a second.
        await new Promise((resolve) => setTimeout(resolve, 1200));
        expect(warnings()).toHaveLength(1);
        expect((await get(run.id)).state).toBe('printing');

        // Five minutes on, the live state may end the run: that is worth a second warning.
        await later(5 * 60_000);
        await until('the second warning', () => warnings().length === 2);
        expect(warnings()[1]?.[1]).toContain('has not answered its history for 5 minutes');

        await leave(id, sim);
        const away = asked(sim);
        await later(60_000);
        await later(60_000);
        expect(asked(sim)).toBe(away);
      });
    });

    it('a run adopted from the history records no loaded spool', async () => {
      const { id, sim } = await newPrinter('Truffle', {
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
          ],
          activeId: 1,
        },
      });
      await until('the spool', () => t.farm.view(id)?.spool?.id === '1');
      await t.runs.create(
        newRun(id, { at: at(-HOUR), ended: { outcome: 'complete', at: at(-HOUR / 2) } }),
      );
      await leave(id, sim);
      job(sim, OTHER, 'completed', 30_000, HOUR);
      shows(sim, OTHER, 'complete');

      await returnTo(id, sim);

      const adopted = await t.runs.waitingRun(id);
      expect(adopted?.path).toBe(OTHER);
      expect(adopted?.slots).toEqual([{ slot: 0, spoolId: null, filamentId: null, manual: null }]);
    });
  });

  it('a printer without a history leaves its runs alone', async () => {
    const { id, sim } = await newPrinter('Biscuit', { history: false });
    await leave(id, sim);
    const { run } = await runFor(id);
    shows(sim, PATH, 'printing');

    await returnTo(id, sim);

    expect((await get(run.id)).state).toBe('printing');
  });

  describe('a start nobody knows the outcome of', () => {
    it('an unclear start with a job after the command carries on', async () => {
      const { id, sim } = await newPrinter('Mocha');
      await leave(id, sim);
      const { run } = await runFor(id, { state: 'unclear' });
      job(sim, PATH, 'in_progress', 30_000, null);
      shows(sim, PATH, 'printing');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ state: 'printing', outcome: null });
      expect((await get(run.id)).jobId).not.toBeNull();
      expect(await runsOf(id)).toHaveLength(1);
    });

    it('an unclear start whose job ended meanwhile ends with the job’s outcome', async () => {
      const { id, sim } = await newPrinter('Latte');
      await leave(id, sim);
      const { run } = await runFor(id, { state: 'unclear' });
      job(sim, PATH, 'completed', 30_000, HOUR);
      shows(sim, PATH, 'complete');

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({ state: 'ended', outcome: 'complete' });
      expect((await get(run.id)).reachedAt.ended).toEqual(at(HOUR));
      // Its job is the run’s, so no second run is made of it.
      expect(await runsOf(id)).toHaveLength(1);
    });

    it('one with no job and an idle printer ends with did not start, and the parts are wanted again', async () => {
      const { id, sim } = await newPrinter('Espresso');
      await leave(id, sim);
      const { run, batchId } = await runFor(id, { state: 'unclear' });
      // A print of the same file from before the command is not the start.
      job(sim, PATH, 'completed', -3 * HOUR, -2 * HOUR);
      shows(sim, null, 'standby');
      // Until the answer, the four handles count as on their way.
      expect((await t.runs.forBatches([batchId])).get(batchId)).toEqual({
        [seeded.parts.handle]: 4,
      });

      await returnTo(id, sim);

      expect(await get(run.id)).toMatchObject({
        state: 'ended',
        outcome: 'error',
        reason: 'it did not start',
        settledAt: null,
      });
      expect(await t.runs.open(id)).toBeNull();
      expect(await goodIn(batchId)).toBe(0);
      expect((await t.runs.forBatches([batchId])).get(batchId) ?? {}).toEqual({});
    });

    it('one with no job on a printer that prints its file is left to the live state', async () => {
      const { id, sim } = await newPrinter('Macchiato');
      await leave(id, sim);
      const { run } = await runFor(id, { state: 'unclear' });
      shows(sim, PATH, 'printing');

      await returnTo(id, sim);

      await until('the print', async () => (await get(run.id)).state === 'printing');
    });

    it('a printer without a history keeps the run unclear for a person to answer', async () => {
      const { id, sim } = await newPrinter('Cortado', { history: false });
      await leave(id, sim);
      const { run } = await runFor(id, { state: 'unclear' });
      shows(sim, null, 'standby');

      await returnTo(id, sim);

      expect((await get(run.id)).state).toBe('unclear');
    });
  });
});
