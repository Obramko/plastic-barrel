import {
  filamentKey,
  landingLines,
  type RunDetails,
  runFilaments,
  settlement,
} from '@plastic-barrel/core';
import type { NewRun } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let admin: string;
let viewer: string;
let mittens: string;
let versionId: string;
let sim: PrintFarm['sims'][number];

const PATH = 'Wand handles x4.gcode';

function send(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** A new part so each test counts its own stock. */
async function newPart(name: string): Promise<string> {
  return (await farm.t.parts.create(name)).id;
}

async function batchOf(
  name: string,
  partId: string,
  count: number,
): Promise<{ orderId: string; batchId: string }> {
  const created = await farm.t.orders.create(
    {
      name,
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId, count },
      batchSize: count,
      parts: [],
    },
    { userId: null },
  );
  return { orderId: created.order.id, batchId: created.order.batches[0]?.id ?? '' };
}

function newRun(change: Partial<NewRun>): NewRun {
  farm.t.clock.advance(1_000);
  return {
    printerId: mittens,
    printerName: 'Mittens',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'starting',
    yields: {},
    allocation: [],
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: farm.t.clock.now(),
    ...change,
  };
}

let objectCount = 0;

/** The printer skipped this many objects of a part on the run: the version knows them, the run names them. */
async function skip(runId: string, partId: string, count: number): Promise<void> {
  const { database, runs } = farm.t;
  const names: string[] = [];
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    names.push(`clip_${objectCount}`);
    rows.push({
      version_id: versionId,
      position: objectCount,
      name: `clip_${objectCount}`,
      outline: null,
      part_id: partId,
    });
    objectCount += 1;
  }
  await database.db.insertInto('plate_version_objects').values(rows).execute();
  await runs.setExcluded(runId, names);
}

/**
 * A run that ended complete and settled the way the run tracker settles it: the rejects and the
 * mark kept, the good lines landed, all in one transaction.
 */
async function settledRun(
  change: Partial<NewRun>,
  said: {
    rejects?: Record<string, number>;
    some?: boolean;
    /** Objects of a part the printer skipped before the clear. */
    skipped?: { partId: string; count: number };
  } = {},
): Promise<string> {
  const { t } = farm;
  const created = await t.runs.create(newRun(change));
  await t.runs.setState(created.id, 'ended', t.clock.now(), { outcome: 'complete' });
  if (said.skipped !== undefined) await skip(created.id, said.skipped.partId, said.skipped.count);
  const run = await t.runs.get(created.id);
  if (run === null) throw new Error('The run is gone');
  const outcome = said.some === true ? 'some_rejected' : { rejects: said.rejects ?? {} };
  const skipped = (await t.runs.excludedParts([run])).get(run.id) ?? {};
  const known = { ...run.rejects };
  for (const [partId, count] of Object.entries(skipped))
    known[partId] = (known[partId] ?? 0) + count;
  const { rejects, details, land } = settlement(landingLines(run), outcome, known, skipped);
  await t.runs.settle(
    run.id,
    t.clock.now(),
    { rejects, ...(details === null ? {} : { details }) },
    (trx) =>
      land.length === 0
        ? Promise.resolve(null)
        : t.stock.recordGoodParts(
            { runId: run.id, lines: land, filaments: {} },
            { userId: null },
            trx,
          ),
  );
  return run.id;
}

async function countIn(batchId: string): Promise<number> {
  const lots = await farm.t.stock.lots({ batchId });
  return lots.reduce((sum, lot) => sum + lot.count, 0);
}

async function freeOf(partId: string): Promise<number> {
  const lots = await farm.t.stock.lots({ partId, free: true });
  return lots.reduce((sum, lot) => sum + lot.count, 0);
}

async function anywhere(partId: string): Promise<number> {
  const lots = await farm.t.stock.lots({ partId });
  return lots.reduce((sum, lot) => sum + lot.count, 0);
}

/** How many parts of this part left the system boxed. */
async function movedOut(partId: string): Promise<number> {
  const rows = await farm.t.database.db
    .selectFrom('stock_movements')
    .innerJoin('stock_lots', 'stock_lots.id', 'stock_movements.lot_id')
    .select('stock_movements.delta')
    .where('stock_lots.part_id', '=', partId)
    .where('stock_movements.reason', '=', 'boxed')
    .execute();
  return rows.reduce((sum, row) => sum + Math.abs(row.delta), 0);
}

const detailsOf = async (runId: string): Promise<RunDetails | null | undefined> =>
  (await farm.t.runs.get(runId))?.details;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('luna', 'nap-nap-nap', ['viewer']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  viewer = await farm.t.login('luna', 'nap-nap-nap');
  const plate = await farm.plateOf('Wand handles x4');
  versionId = plate.versionId;
  const printer = await farm.addPrinter('Mittens', {}, undefined, (made) =>
    made.files.put(PATH, new Uint8Array(4)),
  );
  mittens = printer.id;
  sim = printer.sim;
});

afterAll(async () => {
  await farm?.close();
});

describe('changing the rejects of a settled run', () => {
  it('lowering rejects lands the clip back in its batch', async () => {
    const clip = await newPart('Feather clip A');
    const { orderId, batchId } = await batchOf('Lower rejects', clip, 4);
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId, batchId, partId: clip, count: 4 }] },
      { rejects: { [clip]: 3 } },
    );
    expect(await countIn(batchId)).toBe(1);
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ id: runId, rejects: { [clip]: 1 }, details: null });
    expect(await countIn(batchId)).toBe(3);
    const none = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, { rejects: {} });
    expect(none.json().rejects).toEqual({});
    expect(await countIn(batchId)).toBe(4);
  });

  it('raising rejects takes the parts back from the batch that has them open', async () => {
    const clip = await newPart('Feather clip B');
    const { orderId, batchId } = await batchOf('Raise rejects', clip, 8);
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId, batchId, partId: clip, count: 4 }],
    });
    expect(await countIn(batchId)).toBe(4);
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 3 },
    });
    expect(answer.statusCode).toBe(200);
    expect(await countIn(batchId)).toBe(1);
  });

  it('raising rejects on a closed batch changes the run and not the box', async () => {
    const clip = await newPart('Laser mouse shell');
    const { orderId, batchId } = await batchOf('Closed batch', clip, 4);
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId, batchId, partId: clip, count: 4 }],
    });
    expect(await countIn(batchId)).toBe(4);
    await farm.t.orders.closeBatch(batchId, {}, { userId: null });
    const boxed = await movedOut(clip);
    expect(boxed).toBe(4);
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 2 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rejects).toEqual({ [clip]: 2 });
    expect(await anywhere(clip)).toBe(0);
    expect(await movedOut(clip)).toBe(4);
  });

  it('rejects that took nothing back are remembered, so lowering them lands nothing', async () => {
    const clip = await newPart('Cat wand clip, boxed');
    const { orderId, batchId } = await batchOf('Boxed clips', clip, 10);
    const runId = await settledRun({
      yields: { [clip]: 10 },
      allocation: [{ orderId, batchId, partId: clip, count: 10 }],
    });
    await farm.t.orders.closeBatch(batchId, {}, { userId: null });
    expect(await movedOut(clip)).toBe(10);
    const raised = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 3 },
    });
    expect(raised.statusCode).toBe(200);
    expect((await farm.t.runs.get(runId))?.rejectsUntaken).toEqual({ [clip]: 3 });
    expect(await anywhere(clip)).toBe(0);
    const lowered = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: {},
    });
    expect(lowered.statusCode).toBe(200);
    expect((await farm.t.runs.get(runId))?.rejectsUntaken).toEqual({});
    // The plate made 10 and the books still show 10, all of them boxed.
    expect(await anywhere(clip)).toBe(0);
    expect(await movedOut(clip)).toBe(10);
  });

  it('a partly boxed run takes what it finds, remembers the rest and forgives it first when lowered', async () => {
    const clip = await newPart('Cat wand clip, half boxed');
    const runId = await settledRun({ source: 'printer', yields: { [clip]: 10 }, allocation: [] });
    // Another order's batch takes six of the ten free parts and is boxed.
    const { batchId } = await batchOf('Took six', clip, 6);
    await farm.t.orders.closeBatch(batchId, {}, { userId: null });
    expect(await freeOf(clip)).toBe(4);
    expect(await movedOut(clip)).toBe(6);
    const raised = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 6 },
    });
    expect(raised.statusCode).toBe(200);
    expect(await freeOf(clip)).toBe(0);
    expect((await farm.t.runs.get(runId))?.rejectsUntaken).toEqual({ [clip]: 2 });
    // Five parts come back as good: two of them never left stock, so three land.
    const lowered = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(lowered.statusCode).toBe(200);
    expect((await farm.t.runs.get(runId))?.rejectsUntaken).toEqual({});
    expect(await freeOf(clip)).toBe(3);
    expect(await movedOut(clip)).toBe(6);
  });

  it('the old take-back route refuses a settled run and points to its rejects', async () => {
    const clip = await newPart('Cat wand clip, old route');
    const runId = await settledRun({ source: 'printer', yields: { [clip]: 4 }, allocation: [] });
    const answer = await send('POST', '/api/stock/good-parts/take-back', operator, {
      runId,
      partId: clip,
      count: 1,
    });
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('run_has_outcome');
    expect(await freeOf(clip)).toBe(4);
  });

  it('raising rejects after another batch took the free stock takes what it finds and never goes below zero', async () => {
    const clip = await newPart('Scratching post cap');
    const runId = await settledRun({ source: 'printer', yields: { [clip]: 4 }, allocation: [] });
    expect(await freeOf(clip)).toBe(4);
    // Another order's batch takes three of the four free parts and is boxed.
    const { batchId } = await batchOf('Took the free stock', clip, 3);
    expect(await countIn(batchId)).toBe(3);
    await farm.t.orders.closeBatch(batchId, {}, { userId: null });
    expect(await freeOf(clip)).toBe(1);
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 4 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rejects).toEqual({ [clip]: 4 });
    // It took the one part it found; the three in the box stay.
    expect(await anywhere(clip)).toBe(0);
    expect(await movedOut(clip)).toBe(3);
  });

  it('entering numbers clears needs_details and closes the notification', async () => {
    const clip = await newPart('Cat wand clip');
    const { orderId, batchId } = await batchOf('Needs details', clip, 4);
    // A real clear: the printer prints the run, a person says some are rejected.
    const created = await farm.t.runs.create(
      newRun({
        yields: { [clip]: 4 },
        allocation: [{ orderId, batchId, partId: clip, count: 4 }],
      }),
    );
    await farm.t.hooks.runChanged.promise({ runId: created.id, printerId: mittens });
    sim.startPrint(PATH);
    await until('the print', async () => (await farm.t.runs.get(created.id))?.state === 'printing');
    sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(created.id))?.state === 'ended');
    await until('the plate waits', () => farm.t.farm.view(mittens)?.state === 'awaiting_clear');
    const cleared = await send('POST', '/api/printers/plate-cleared', operator, {
      printers: [{ id: mittens, runId: created.id, outcome: 'some_rejected' }],
    });
    expect(cleared.statusCode).toBe(200);
    await until('the mark', async () => (await detailsOf(created.id)) === 'needs_details');
    expect(await countIn(batchId)).toBe(0);
    const open = await farm.t.notifications.open(['run_needs_details']);
    expect(open.filter((notification) => notification.printerId === mittens)).toHaveLength(1);
    const count = await send('GET', '/api/print-runs/details-count', viewer);
    expect(count.json().count).toBeGreaterThanOrEqual(1);
    const listed = await send('GET', '/api/print-runs?details=any', viewer);
    expect(listed.json().map((run: { id: string }) => run.id)).toContain(created.id);

    const answer = await send('PUT', `/api/print-runs/${created.id}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ rejects: { [clip]: 1 }, details: null });
    expect(await countIn(batchId)).toBe(3);
    const still = await farm.t.notifications.open(['run_needs_details']);
    expect(still.filter((notification) => notification.printerId === mittens)).toEqual([]);
  });

  it('rejects above the yield are refused with reject_above_yield', async () => {
    const clip = await newPart('Cat wand clip A');
    const { orderId, batchId } = await batchOf('Too many', clip, 4);
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId, batchId, partId: clip, count: 4 }],
    });
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 5 },
    });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().code).toBe('reject_above_yield');
    expect((await farm.t.runs.get(runId))?.rejects).toEqual({});
    expect(await countIn(batchId)).toBe(4);
  });

  it('an operator without prints.reject cannot change an old run', async () => {
    const clip = await newPart('Cat wand clip B');
    const { orderId, batchId } = await batchOf('Not allowed', clip, 4);
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId, batchId, partId: clip, count: 4 }],
    });
    const refused = await send('PUT', `/api/print-runs/${runId}/rejects`, viewer, {
      rejects: { [clip]: 1 },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
    const allGood = await send('POST', `/api/print-runs/${runId}/all-good`, viewer);
    expect(allGood.statusCode).toBe(403);
    expect(await countIn(batchId)).toBe(4);
    const allowed = await send('PUT', `/api/print-runs/${runId}/rejects`, admin, {
      rejects: { [clip]: 1 },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it('refuses a run that is not settled yet and a run that delivered nothing', async () => {
    const waiting = await farm.t.runs.create(newRun({}));
    await farm.t.runs.setState(waiting.id, 'ended', farm.t.clock.now(), { outcome: 'complete' });
    const early = await send('PUT', `/api/print-runs/${waiting.id}/rejects`, operator, {
      rejects: {},
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().code).toBe('run_not_settled');

    const cancelled = await farm.t.runs.create(newRun({}));
    await farm.t.runs.setState(cancelled.id, 'ended', farm.t.clock.now(), {
      outcome: 'cancelled',
    });
    await farm.t.runs.markSettled(cancelled.id, farm.t.clock.now());
    const nothing = await send('PUT', `/api/print-runs/${cancelled.id}/rejects`, operator, {
      rejects: {},
    });
    expect(nothing.statusCode).toBe(409);
    expect(nothing.json().code).toBe('run_delivered_nothing');

    const unknown = await send(
      'PUT',
      '/api/print-runs/6f1c2f3a-0000-4000-8000-000000000000/rejects',
      operator,
      { rejects: {} },
    );
    expect(unknown.statusCode).toBe(404);
  });

  it('changing a check_rejects run settles it like any other and clears the mark', async () => {
    const clip = await newPart('Cat wand clip C');
    const { orderId, batchId } = await batchOf('Check rejects', clip, 8);
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId, batchId, partId: clip, count: 4 }],
    });
    await farm.t.runs.setDetails(runId, 'check_rejects');
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(await detailsOf(runId)).toBeNull();
    expect(await countIn(batchId)).toBe(3);
  });
});

describe('finishing a run that needs details', () => {
  it('lands a needs_details run as good and clears the mark', async () => {
    const clip = await newPart('Cat wand clip D');
    const { orderId, batchId } = await batchOf('All good', clip, 4);
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId, batchId, partId: clip, count: 4 }] },
      { some: true },
    );
    expect(await detailsOf(runId)).toBe('needs_details');
    expect(await countIn(batchId)).toBe(0);
    const answer = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rejects).toEqual({});
    expect(answer.json().details).toBeNull();
    expect(await countIn(batchId)).toBe(4);
    // A second answer finds no mark and lands nothing again.
    const again = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('no_details_mark');
    expect(await countIn(batchId)).toBe(4);
  });

  it('two answers at once land the parts once', async () => {
    const clip = await newPart('Cat wand clip G');
    const { orderId, batchId } = await batchOf('At once', clip, 8);
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId, batchId, partId: clip, count: 4 }] },
      { some: true },
    );
    const answers = await Promise.all([
      send('POST', `/api/print-runs/${runId}/all-good`, operator),
      send('POST', `/api/print-runs/${runId}/all-good`, admin),
    ]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(await countIn(batchId)).toBe(4);
  });

  it('clears check_rejects without touching the stock', async () => {
    const clip = await newPart('Cat wand clip E');
    const { orderId, batchId } = await batchOf('Confirmed', clip, 8);
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId, batchId, partId: clip, count: 4 }] },
      { rejects: { [clip]: 1 } },
    );
    await farm.t.runs.setDetails(runId, 'check_rejects');
    const answer = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ details: null, rejects: { [clip]: 1 } });
    expect(await countIn(batchId)).toBe(3);
  });

  it('refuses a run with no mark', async () => {
    const clip = await newPart('Cat wand clip F');
    const runId = await settledRun({ source: 'printer', yields: { [clip]: 2 }, allocation: [] });
    const answer = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('no_details_mark');
  });
});

interface Recounted {
  rows: Array<{ partId: string; filamentKey: string; printed: number }>;
  spread: Record<string, Record<string, number>>;
}

function recount(
  session: string,
  runIds: string[],
  rows: Array<{ partId: string; filamentKey: string; rejected?: number; good?: number }>,
  preview = false,
) {
  return send('POST', '/api/print-runs/recount', session, { runIds, rows, preview });
}

/** A run of free stock that waits for its numbers, as a clear with "some rejected" leaves it. */
function waitingRun(partId: string, count: number): Promise<string> {
  return settledRun(
    { source: 'printer', yields: { [partId]: count }, allocation: [] },
    { some: true },
  );
}

/** The key the run's part carries when its parts have no roles on the version. */
const NO_ROLES = 'none';

describe('recounting a pile of parts over several runs', () => {
  it('the spec’s pile of 66 clips gives 3, 2, 2, 2 and six 1s', async () => {
    const clip = await newPart('Recount clip');
    const sizes = [6, 6, 6, 6, 12, 6, 6, 6, 6, 6];
    const ids: string[] = [];
    for (const size of sizes) ids.push(await waitingRun(clip, size));
    expect(await freeOf(clip)).toBe(0);
    const answer = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, rejected: 15 },
    ]);
    expect(answer.statusCode).toBe(200);
    const body = answer.json() as Recounted;
    expect(body.rows).toEqual([{ partId: clip, filamentKey: NO_ROLES, printed: 66 }]);
    const given = ids.map((id) => body.spread[id]?.[clip]);
    expect(given[4]).toBe(3);
    // The oldest three of the nine runs of 6 get the extra one.
    expect(given.filter((_, index) => index !== 4)).toEqual([2, 2, 2, 1, 1, 1, 1, 1, 1]);
    for (const [index, id] of ids.entries()) {
      const run = await farm.t.runs.get(id);
      expect(run?.rejects).toEqual({ [clip]: given[index] });
      expect(run?.details).toBeNull();
    }
    // The 51 good clips landed as free stock.
    expect(await freeOf(clip)).toBe(51);
  });

  it('a good count of 60 means 6 rejected', async () => {
    const clip = await newPart('Recount good clip');
    const ids: string[] = [];
    for (let index = 0; index < 11; index += 1) ids.push(await waitingRun(clip, 6));
    const answer = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, good: 60 },
    ]);
    expect(answer.statusCode).toBe(200);
    const spread = (answer.json() as Recounted).spread;
    expect(ids.map((id) => spread[id]?.[clip])).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    expect(await freeOf(clip)).toBe(60);
  });

  it('a good count above what was printed is refused with the row named, and nothing is written', async () => {
    const clip = await newPart('Recount over clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 6)];
    const answer = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, good: 13 },
    ]);
    expect(answer.statusCode).toBe(400);
    expect(answer.json().code).toBe('recount_row_invalid');
    expect(answer.json().error).toContain(clip);
    const more = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, rejected: 13 },
    ]);
    expect(more.statusCode).toBe(400);
    expect(more.json().code).toBe('recount_row_invalid');
    for (const id of ids) expect(await detailsOf(id)).toBe('needs_details');
    expect(await freeOf(clip)).toBe(0);
  });

  it('a row for a part or a filament no ticked run yields is refused', async () => {
    const clip = await newPart('Recount known clip');
    const stranger = await newPart('Recount stranger clip');
    const ids = [await waitingRun(clip, 6)];
    const part = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, rejected: 1 },
      { partId: stranger, filamentKey: NO_ROLES, rejected: 1 },
    ]);
    expect(part.statusCode).toBe(400);
    expect(part.json().code).toBe('recount_row_invalid');
    expect(part.json().error).toContain(stranger);
    const filament = await recount(operator, ids, [
      { partId: clip, filamentKey: 'body=pink', rejected: 1 },
    ]);
    expect(filament.statusCode).toBe(400);
    expect(filament.json().code).toBe('recount_row_invalid');
    const twice = await recount(operator, ids, [
      { partId: clip, filamentKey: NO_ROLES, rejected: 1 },
      { partId: clip, filamentKey: NO_ROLES, rejected: 2 },
    ]);
    expect(twice.statusCode).toBe(400);
    expect(twice.json().code).toBe('recount_row_invalid');
    expect(await detailsOf(ids[0] ?? '')).toBe('needs_details');
  });

  it('preview gives the spread and writes nothing', async () => {
    const clip = await newPart('Recount preview clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 6)];
    const answer = await recount(
      operator,
      ids,
      [{ partId: clip, filamentKey: NO_ROLES, rejected: 3 }],
      true,
    );
    expect(answer.statusCode).toBe(200);
    const spread = (answer.json() as Recounted).spread;
    expect(ids.map((id) => spread[id]?.[clip])).toEqual([2, 1]);
    for (const id of ids) {
      const run = await farm.t.runs.get(id);
      expect(run?.details).toBe('needs_details');
      expect(run?.rejects).toEqual({});
    }
    expect(await anywhere(clip)).toBe(0);
  });

  it('an empty row means no rejects: the runs land whole', async () => {
    const clip = await newPart('Recount empty clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 4)];
    const answer = await recount(operator, ids, []);
    expect(answer.statusCode).toBe(200);
    expect((answer.json() as Recounted).rows).toEqual([
      { partId: clip, filamentKey: NO_ROLES, printed: 10 },
    ]);
    expect(await freeOf(clip)).toBe(10);
    for (const id of ids) expect(await detailsOf(id)).toBeNull();
  });

  it('a check_rejects run takes back parts that landed', async () => {
    const clip = await newPart('Recount landed clip');
    const checked = await settledRun(
      { source: 'printer', yields: { [clip]: 4 }, allocation: [] },
      { rejects: { [clip]: 1 } },
    );
    await farm.t.runs.setDetails(checked, 'check_rejects');
    const waiting = await waitingRun(clip, 4);
    expect(await freeOf(clip)).toBe(3);
    const answer = await recount(
      operator,
      [checked, waiting],
      [{ partId: clip, filamentKey: NO_ROLES, rejected: 4 }],
    );
    expect(answer.statusCode).toBe(200);
    expect((answer.json() as Recounted).spread).toEqual({
      [checked]: { [clip]: 2 },
      [waiting]: { [clip]: 2 },
    });
    expect((await farm.t.runs.get(checked))?.rejects).toEqual({ [clip]: 2 });
    expect(await detailsOf(checked)).toBeNull();
    // The checked run kept 2 of its 4 (it had 3), the waiting one landed 2 of 4.
    expect(await freeOf(clip)).toBe(4);
  });

  it('keeps pink and black apart and leaves other parts of the run alone', async () => {
    const { t } = farm;
    const version = await t.plates.version(versionId);
    const roles = version?.roles ?? [];
    const keyOf = (filamentId: string): string => {
      const run = {
        slots: [{ slot: 0, spoolId: null, filamentId, manual: null }],
        spoolChanges: [],
      };
      return filamentKey(runFilaments(run, roles)[farm.handle]);
    };
    const pink = keyOf('pink');
    const black = keyOf('black');
    expect(pink).not.toBe(black);
    const other = await newPart('Recount other part');
    const slot = (filamentId: string) => [{ slot: 0, spoolId: null, filamentId, manual: null }];
    const pinkRun = await settledRun(
      {
        source: 'printer',
        yields: { [farm.handle]: 4, [other]: 2 },
        allocation: [],
        slots: slot('pink'),
      },
      { some: true },
    );
    const blackRun = await settledRun(
      { source: 'printer', yields: { [farm.handle]: 4 }, allocation: [], slots: slot('black') },
      { some: true },
    );
    const before = await freeOf(farm.handle);
    const answer = await recount(
      operator,
      [pinkRun, blackRun],
      [{ partId: farm.handle, filamentKey: pink, rejected: 1 }],
    );
    expect(answer.statusCode).toBe(200);
    const body = answer.json() as Recounted;
    expect(body.rows).toEqual(
      expect.arrayContaining([
        { partId: farm.handle, filamentKey: pink, printed: 4 },
        { partId: farm.handle, filamentKey: black, printed: 4 },
        { partId: other, filamentKey: NO_ROLES, printed: 2 },
      ]),
    );
    expect(body.rows).toHaveLength(3);
    expect(body.spread[pinkRun]).toEqual({ [farm.handle]: 1, [other]: 0 });
    expect(body.spread[blackRun]).toEqual({ [farm.handle]: 0 });
    expect(await freeOf(farm.handle)).toBe(before + 3 + 4);
    expect(await freeOf(other)).toBe(2);
  });

  it('a ticked run with no mark is refused and nothing is written', async () => {
    const clip = await newPart('Recount unmarked clip');
    const waiting = await waitingRun(clip, 6);
    const plain = await settledRun({ source: 'printer', yields: { [clip]: 6 }, allocation: [] });
    const refused = await recount(
      operator,
      [waiting, plain],
      [{ partId: clip, filamentKey: NO_ROLES, rejected: 2 }],
    );
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('run_has_no_details');
    expect(await detailsOf(waiting)).toBe('needs_details');
    expect(await freeOf(clip)).toBe(6);
  });

  it('refuses a run that is not settled, a missing run, no runs and a reader', async () => {
    const early = await farm.t.runs.create(newRun({}));
    await farm.t.runs.setState(early.id, 'ended', farm.t.clock.now(), { outcome: 'complete' });
    const notYet = await recount(operator, [early.id], []);
    expect(notYet.statusCode).toBe(409);
    expect(notYet.json().code).toBe('run_not_settled');
    const missing = await recount(operator, ['6f1c2f3a-0000-4000-8000-000000000000'], []);
    expect(missing.statusCode).toBe(404);
    const none = await recount(operator, [], []);
    expect(none.statusCode).toBe(400);
    const clip = await newPart('Recount reader clip');
    const waiting = await waitingRun(clip, 2);
    const reader = await recount(viewer, [waiting], []);
    expect(reader.statusCode).toBe(403);
    expect(await detailsOf(waiting)).toBe('needs_details');
  });

  it('two recounts of one pile at once land it once', async () => {
    const clip = await newPart('Recount twice clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 6)];
    const rows = [{ partId: clip, filamentKey: NO_ROLES, rejected: 2 }];
    const answers = await Promise.all([
      recount(operator, ids, rows),
      recount(admin, ids.toReversed(), rows),
    ]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(await freeOf(clip)).toBe(10);
  });
});

describe('the parts the printer skipped are a floor for the rejects', () => {
  it('a change of rejects below the skipped parts is refused and nothing changes', async () => {
    const clip = await newPart('Skipped floor clip');
    const { orderId, batchId } = await batchOf('Skipped floor', clip, 6);
    const runId = await settledRun(
      { yields: { [clip]: 6 }, allocation: [{ orderId, batchId, partId: clip, count: 6 }] },
      { rejects: { [clip]: 2 }, skipped: { partId: clip, count: 2 } },
    );
    expect(await countIn(batchId)).toBe(4);
    const refused = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('reject_below_skipped');
    expect(refused.json().error).toContain(clip);
    const none = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, { rejects: {} });
    expect(none.statusCode).toBe(400);
    expect(none.json().code).toBe('reject_below_skipped');
    expect((await farm.t.runs.get(runId))?.rejects).toEqual({ [clip]: 2 });
    expect(await countIn(batchId)).toBe(4);
    const floor = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 3 },
    });
    expect(floor.statusCode).toBe(200);
    expect(await countIn(batchId)).toBe(3);
  });

  it('a recount keeps the skipped clip as a reject and never lands it', async () => {
    const clip = await newPart('Skipped recount clip');
    const waiting = await settledRun(
      { source: 'printer', yields: { [clip]: 6 }, allocation: [] },
      { some: true, skipped: { partId: clip, count: 1 } },
    );
    expect((await farm.t.runs.get(waiting))?.rejects).toEqual({ [clip]: 1 });
    const answer = await recount(operator, [waiting], []);
    expect(answer.statusCode).toBe(200);
    // Five clips were printed and could be counted; the sixth was skipped.
    expect((answer.json() as Recounted).rows).toEqual([
      { partId: clip, filamentKey: NO_ROLES, printed: 5 },
    ]);
    expect((await farm.t.runs.get(waiting))?.rejects).toEqual({ [clip]: 1 });
    expect(await freeOf(clip)).toBe(5);
  });

  it('a recount adds its share to the skipped clips of each run', async () => {
    const clip = await newPart('Skipped share clip');
    const first = await settledRun(
      { source: 'printer', yields: { [clip]: 6 }, allocation: [] },
      { some: true, skipped: { partId: clip, count: 1 } },
    );
    const second = await waitingRun(clip, 6);
    const answer = await recount(
      operator,
      [first, second],
      [{ partId: clip, filamentKey: NO_ROLES, rejected: 2 }],
    );
    expect(answer.statusCode).toBe(200);
    const body = answer.json() as Recounted;
    expect(body.rows).toEqual([{ partId: clip, filamentKey: NO_ROLES, printed: 11 }]);
    // 5 and 6 are counted: the shares are 0 and 1 by the floor, the leftover one goes to the larger remainder.
    expect((await farm.t.runs.get(first))?.rejects).toEqual({ [clip]: 2 });
    expect((await farm.t.runs.get(second))?.rejects).toEqual({ [clip]: 1 });
    expect(await freeOf(clip)).toBe(9);
  });
});
