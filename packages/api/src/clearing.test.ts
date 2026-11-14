import type { NewRun } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ClearError, type PlateClearing } from './clearing.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let seeded: SeededCatalog;
let mittens: string;
let versionId: string;
let clearing: PlateClearing;

const PATH = 'Cat Café/Wand handles x4 v1.gcode';

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const stateOf = async (id: string) => (await t.runs.get(id))?.state;

/** A run a second after the last, so the newest run is plain to see. */
function newRun(change: Partial<NewRun> = {}): NewRun {
  t.clock.advance(1_000);
  return {
    printerId: mittens,
    printerName: 'Mittens',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'starting',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
    ...change,
  };
}

async function batchOf(name: string): Promise<{ orderId: string; batchId: string }> {
  const created = await t.orders.create(
    {
      name,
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

/** A run of 4 handles for a new batch, printed to the end; the plate waits to be cleared. */
async function finishedRun(
  name: string,
): Promise<{ runId: string; batchId: string; orderId: string }> {
  const { orderId, batchId } = await batchOf(name);
  const run = await t.runs.create(
    newRun({ allocation: [{ orderId, batchId, partId: seeded.parts.handle, count: 4 }] }),
  );
  await t.hooks.runChanged.promise({ runId: run.id, printerId: mittens });
  sim.startPrint(PATH);
  await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
  sim.finishPrint('complete');
  await until('the end', async () => (await stateOf(run.id)) === 'ended');
  await until('the plate waits', () => t.farm.view(mittens)?.state === 'awaiting_clear');
  return { runId: run.id, batchId, orderId };
}

let objectCount = 0;

/** The printer skipped this many handles of the run: the version knows them and the run names them. */
async function skipHandles(runId: string, count: number): Promise<void> {
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    objectCount += 1;
    names.push(`handle_${objectCount}`);
  }
  await t.database.db
    .insertInto('plate_version_objects')
    .values(
      names.map((name, offset) => ({
        version_id: versionId,
        position: objectCount - count + offset,
        name,
        outline: null,
        part_id: seeded.parts.handle,
      })),
    )
    .execute();
  await t.runs.setExcluded(runId, names);
}

async function goodIn(batchId: string): Promise<number> {
  const lots = await t.stock.lots({ batchId });
  return lots.reduce((sum, lot) => sum + lot.count, 0);
}

async function printedMovements(runId: string): Promise<number> {
  const rows = await t.database.db
    .selectFrom('stock_movements')
    .select('id')
    .where('run_id', '=', runId)
    .where('reason', '=', 'printed')
    .execute();
  return rows.length;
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
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sim.files.put(PATH, new Uint8Array(4));
  const printer = await t.printers.create({
    name: 'Mittens',
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  mittens = printer.id;
  await t.farm.reload(mittens);
  await until('Mittens online', () => t.farm.view(mittens)?.snapshot.klippy === 'ready');
  clearing = t.clearing;
});

afterEach(async () => {
  const open = await t.runs.open(mittens);
  if (open !== null) {
    await t.runs.setState(open.id, 'ended', t.clock.now(), { outcome: 'error' });
  }
  if (t.farm.view(mittens)?.snapshot.job.state === 'printing') sim.finishPrint('cancelled');
  await until('Mittens done', () => t.farm.view(mittens)?.snapshot.job.state !== 'printing');
  await clearing.clear([{ printerId: mittens }], null);
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('clearing a plate with an outcome', () => {
  it('a plain clear lands every good line in one transaction', async () => {
    const { runId, batchId } = await finishedRun('Plain wands');
    const result = await clearing.clear([{ printerId: mittens, runId }], null);
    expect(result.views.map((view) => view.id)).toEqual([mittens]);
    expect(result.repeats).toEqual([]);
    expect(await goodIn(batchId)).toBe(4);
    expect((await t.runs.get(runId))?.rejects).toEqual({});
    expect((await t.runs.get(runId))?.details).toBeNull();
    expect((await t.runs.get(runId))?.settledAt).not.toBeNull();
  });

  it('a settle whose landing fails leaves the run unsettled', async () => {
    const { runId } = await finishedRun('Failed landing wands');
    await expect(
      t.runs.settle(runId, t.clock.now(), { rejects: { [seeded.parts.handle]: 1 } }, async () => {
        throw new Error('The cat knocked the stock over');
      }),
    ).rejects.toThrow('The cat knocked the stock over');
    expect((await t.runs.get(runId))?.settledAt).toBeNull();
    expect((await t.runs.get(runId))?.rejects).toEqual({});
  });

  it('all rejected lands nothing and settles', async () => {
    const { runId, batchId } = await finishedRun('Rejected wands');
    await clearing.clear([{ printerId: mittens, runId, outcome: 'all_rejected' }], null);
    expect(await goodIn(batchId)).toBe(0);
    expect(await t.runs.get(runId)).toMatchObject({
      rejects: { [seeded.parts.handle]: 4 },
      details: null,
    });
    expect((await t.runs.get(runId))?.settledAt).not.toBeNull();
    expect(await t.runs.forBatches([batchId])).toEqual(new Map());
  });

  it('some rejected settles, lands nothing and marks needs_details', async () => {
    const { runId, batchId } = await finishedRun('Some rejected wands');
    await clearing.clear([{ printerId: mittens, runId, outcome: 'some_rejected' }], null);
    expect(await goodIn(batchId)).toBe(0);
    expect((await t.runs.get(runId))?.rejects).toEqual({});
    expect((await t.runs.get(runId))?.details).toBe('needs_details');
    expect((await t.runs.get(runId))?.settledAt).not.toBeNull();
    expect(t.farm.view(mittens)?.state).not.toBe('awaiting_clear');
  });

  it('a run that needs details still counts as running work', async () => {
    const waiting = await finishedRun('Waiting wands');
    expect(await t.runs.forBatches([waiting.batchId])).toEqual(
      new Map([[waiting.batchId, { [seeded.parts.handle]: 4 }]]),
    );
    await clearing.clear(
      [{ printerId: mittens, runId: waiting.runId, outcome: 'some_rejected' }],
      null,
    );
    expect(await t.runs.forBatches([waiting.batchId])).toEqual(
      new Map([[waiting.batchId, { [seeded.parts.handle]: 4 }]]),
    );

    const landed = await finishedRun('Landed wands');
    await clearing.clear([{ printerId: mittens, runId: landed.runId }], null);
    expect(await t.runs.forBatches([landed.batchId])).toEqual(new Map());
  });

  it('rejects with numbers land the rest', async () => {
    const { runId, batchId } = await finishedRun('Counted wands');
    await clearing.clear(
      [{ printerId: mittens, runId, outcome: { rejects: { [seeded.parts.handle]: 1 } } }],
      null,
    );
    expect(await goodIn(batchId)).toBe(3);
    expect(await t.runs.get(runId)).toMatchObject({
      rejects: { [seeded.parts.handle]: 1 },
      details: null,
    });
    expect(await t.runs.forBatches([batchId])).toEqual(new Map());
  });

  it('rejects with numbers below the skipped parts keep the skipped parts as rejects', async () => {
    const { runId, batchId } = await finishedRun('Skipped wands');
    await skipHandles(runId, 1);
    await clearing.clear([{ printerId: mittens, runId, outcome: { rejects: {} } }], null);
    expect(await goodIn(batchId)).toBe(3);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [seeded.parts.handle]: 1 });
  });

  it('rejects above what the plate yields are refused and nothing is cleared', async () => {
    const { runId, batchId } = await finishedRun('Overcounted wands');
    const refused = clearing.clear(
      [{ printerId: mittens, runId, outcome: { rejects: { [seeded.parts.handle]: 5 } } }],
      null,
    );
    await expect(refused).rejects.toBeInstanceOf(ClearError);
    await expect(refused).rejects.toMatchObject({ code: 'reject_above_yield' });
    expect(t.farm.view(mittens)?.state).toBe('awaiting_clear');
    expect(await goodIn(batchId)).toBe(0);
    expect((await t.runs.get(runId))?.settledAt).toBeNull();
  });

  it('a clear naming an old run is stale', async () => {
    const old = await finishedRun('Old wands');
    await clearing.clear([{ printerId: mittens, runId: old.runId }], null);
    const current = await finishedRun('Current wands');
    const stale = clearing.clear(
      [{ printerId: mittens, runId: old.runId, outcome: 'all_rejected' }],
      null,
    );
    await expect(stale).rejects.toMatchObject({ code: 'stale_clear' });
    await expect(stale).rejects.toThrow('Mittens');
    expect(t.farm.view(mittens)?.state).toBe('awaiting_clear');
    expect((await t.runs.get(current.runId))?.settledAt).toBeNull();
    expect(await goodIn(current.batchId)).toBe(0);
  });

  it('the tile and a second clear in the same second land once', async () => {
    const { runId, batchId } = await finishedRun('Twice tapped wands');
    await Promise.all([
      clearing.clear([{ printerId: mittens, runId }], null),
      clearing.clear([{ printerId: mittens, runId }], null),
      t.hooks.plateCleared.promise({
        printers: [{ id: mittens, outcome: 'good' }],
        by: null,
        via: 'printer',
      }),
    ]);
    expect(await goodIn(batchId)).toBe(4);
    expect(await printedMovements(runId)).toBe(1);
  });

  it('a clear without a run id clears whatever waits', async () => {
    const run = await t.runs.create(newRun());
    await t.hooks.runChanged.promise({ runId: run.id, printerId: mittens });
    sim.startPrint(PATH);
    await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
    sim.finishPrint('cancelled');
    await until('the plate waits', () => t.farm.view(mittens)?.state === 'awaiting_clear');
    await clearing.clear([{ printerId: mittens }], null);
    expect(t.farm.view(mittens)?.state).not.toBe('awaiting_clear');
  });

  it('a cancelled run on the plate is the one a clear names, and settles with nothing', async () => {
    const { orderId, batchId } = await batchOf('Cancelled on the plate wands');
    const run = await t.runs.create(
      newRun({ allocation: [{ orderId, batchId, partId: seeded.parts.handle, count: 4 }] }),
    );
    await t.hooks.runChanged.promise({ runId: run.id, printerId: mittens });
    sim.startPrint(PATH);
    await until('the run to print', async () => (await stateOf(run.id)) === 'printing');
    sim.finishPrint('cancelled');
    await until('the end', async () => (await stateOf(run.id)) === 'ended');
    await until('the plate waits', () => t.farm.view(mittens)?.state === 'awaiting_clear');
    await clearing.clear([{ printerId: mittens, runId: run.id, outcome: 'all_rejected' }], null);
    expect((await t.runs.get(run.id))?.rejects).toEqual({});
    expect((await t.runs.get(run.id))?.details).toBeNull();
    expect((await t.runs.get(run.id))?.settledAt).not.toBeNull();
    expect(await goodIn(batchId)).toBe(0);
  });

  it('an outcome goes to the run on the plate; an older complete run lands as good', async () => {
    // Run X ended complete and was never settled; then run Y was cancelled on the same plate.
    const x = await batchOf('Left over wands');
    const left = await t.runs.create(
      newRun({ allocation: [{ ...x, partId: seeded.parts.handle, count: 4 }] }),
    );
    await t.runs.setState(left.id, 'ended', t.clock.now(), { outcome: 'complete' });
    t.clock.advance(60_000);
    const y = await batchOf('Cancelled after wands');
    const cancelled = await t.runs.create(
      newRun({ allocation: [{ ...y, partId: seeded.parts.handle, count: 4 }] }),
    );
    await t.hooks.runChanged.promise({ runId: cancelled.id, printerId: mittens });
    sim.startPrint(PATH);
    await until('the run to print', async () => (await stateOf(cancelled.id)) === 'printing');
    sim.finishPrint('cancelled');
    await until('the end', async () => (await stateOf(cancelled.id)) === 'ended');
    await until('the plate waits', () => t.farm.view(mittens)?.state === 'awaiting_clear');

    await clearing.clear(
      [{ printerId: mittens, runId: cancelled.id, outcome: 'all_rejected' }],
      null,
    );
    expect(await goodIn(x.batchId)).toBe(4);
    expect((await t.runs.get(left.id))?.rejects).toEqual({});
    expect((await t.runs.get(left.id))?.details).toBeNull();
    expect((await t.runs.get(left.id))?.settledAt).not.toBeNull();
    expect(await goodIn(y.batchId)).toBe(0);
    expect((await t.runs.get(cancelled.id))?.rejects).toEqual({});
    expect((await t.runs.get(cancelled.id))?.settledAt).not.toBeNull();
  });

  it('of several unsettled runs the older ones land as good and the newest takes the outcome', async () => {
    const older = [];
    for (const name of ['First left wands', 'Second left wands']) {
      const batch = await batchOf(name);
      const run = await t.runs.create(
        newRun({ allocation: [{ ...batch, partId: seeded.parts.handle, count: 4 }] }),
      );
      await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
      t.clock.advance(60_000);
      older.push({ runId: run.id, batchId: batch.batchId });
    }
    const newest = await finishedRun('Newest wands');
    await clearing.clear(
      [{ printerId: mittens, runId: newest.runId, outcome: 'all_rejected' }],
      null,
    );
    for (const { runId, batchId } of older) {
      expect(await goodIn(batchId)).toBe(4);
      expect((await t.runs.get(runId))?.rejects).toEqual({});
    }
    expect(await goodIn(newest.batchId)).toBe(0);
    expect((await t.runs.get(newest.runId))?.rejects).toEqual({ [seeded.parts.handle]: 4 });
  });

  it('a clear that lands nothing still announces the orders whose running work it ended', async () => {
    const heard: string[] = [];
    t.hooks.orderChanged.tap('clearing-test', ({ orderId }) => {
      heard.push(orderId);
    });
    const { runId, orderId } = await finishedRun('Announced wands');
    heard.length = 0;
    await clearing.clear([{ printerId: mittens, runId, outcome: 'all_rejected' }], null);
    expect(heard).toContain(orderId);
  });
});
