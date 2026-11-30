import {
  filamentKey,
  madeLines,
  type RunDetails,
  rectangleBed,
  runFilaments,
  settlement,
} from '@plastic-barrel/core';
import type { NewRun } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { RunTracker } from '../run-tracker.ts';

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

/** A new part so each test counts its own parts. */
async function newPart(name: string): Promise<string> {
  return (await farm.t.parts.create(name)).id;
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
 * mark kept, in one transaction.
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
  const { rejects, details } = settlement(madeLines(run), outcome, known, skipped);
  await t.runs.settle(run.id, t.clock.now(), {
    rejects,
    ...(details === null ? {} : { details }),
  });
  return run.id;
}

const detailsOf = async (runId: string): Promise<RunDetails | null | undefined> =>
  (await farm.t.runs.get(runId))?.details;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('luna', 'nap-nap-nap', ['viewer']);
  await farm.t.accounts.createRole('watchers', {
    labels: { en: 'Watchers' },
    permissions: ['printers.view', 'notifications.view'],
  });
  await farm.t.createUser('stray', 'hiss-hiss-hiss', ['watchers']);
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
  it('lowering rejects keeps the lower count on the run', async () => {
    const clip = await newPart('Feather clip A');
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId: null, partId: clip, count: 4 }] },
      { rejects: { [clip]: 3 } },
    );
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ id: runId, rejects: { [clip]: 1 }, details: null });
    const none = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, { rejects: {} });
    expect(none.json().rejects).toEqual({});
  });

  it('raising rejects keeps the higher count on the run', async () => {
    const clip = await newPart('Feather clip B');
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId: null, partId: clip, count: 4 }],
    });
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 3 },
    });
    expect(answer.statusCode).toBe(200);
  });

  it('entering numbers clears needs_details and closes the notification', async () => {
    const clip = await newPart('Cat wand clip');
    // A real clear: the printer prints the run, a person says some are rejected.
    const created = await farm.t.runs.create(
      newRun({
        yields: { [clip]: 4 },
        allocation: [{ orderId: null, partId: clip, count: 4 }],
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
    const open = await farm.t.notifications.open(['run_needs_details']);
    const notice = open.filter((notification) => notification.printerId === mittens);
    expect(notice).toHaveLength(1);
    // Only people who see the "Needs details" list are told; the group chats are told as before.
    const ids = new Map(
      (await farm.t.accounts.listUsers()).map((user) => [user.username, user.id]),
    );
    expect(notice[0]?.recipientIds).toEqual(
      expect.arrayContaining([ids.get('whiskers'), ids.get('mittens'), ids.get('luna')]),
    );
    expect(notice[0]?.recipientIds).not.toContain(ids.get('stray'));
    // The person who cleared hears of it in their chat (notifications design section 9). A group
    // chat may take its shelf, the dispatcher's, only when its own routing asks for it.
    expect(notice[0]?.shelf).toBe('dispatcher');
    expect(notice[0]?.toGroupChats).toBe(true);
    expect(notice[0]?.privateChatIds).toEqual([ids.get('mittens')]);
    const count = await send('GET', '/api/print-runs/details-count', viewer);
    expect(count.json().count).toBeGreaterThanOrEqual(1);
    const listed = await send('GET', '/api/print-runs?details=any', viewer);
    expect(listed.json().map((run: { id: string }) => run.id)).toContain(created.id);

    const answer = await send('PUT', `/api/print-runs/${created.id}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ rejects: { [clip]: 1 }, details: null });
    const still = await farm.t.notifications.open(['run_needs_details']);
    expect(still.filter((notification) => notification.printerId === mittens)).toEqual([]);
  });

  it('rejects above the yield are refused with reject_above_yield', async () => {
    const clip = await newPart('Cat wand clip A');
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId: null, partId: clip, count: 4 }],
    });
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 5 },
    });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().code).toBe('reject_above_yield');
    expect((await farm.t.runs.get(runId))?.rejects).toEqual({});
  });

  it('an operator without prints.reject cannot change an old run', async () => {
    const clip = await newPart('Cat wand clip B');
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId: null, partId: clip, count: 4 }],
    });
    const refused = await send('PUT', `/api/print-runs/${runId}/rejects`, viewer, {
      rejects: { [clip]: 1 },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
    const allGood = await send('POST', `/api/print-runs/${runId}/all-good`, viewer);
    expect(allGood.statusCode).toBe(403);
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
    const runId = await settledRun({
      yields: { [clip]: 4 },
      allocation: [{ orderId: null, partId: clip, count: 4 }],
    });
    await farm.t.runs.setDetails(runId, 'check_rejects');
    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect(await detailsOf(runId)).toBeNull();
  });
});

describe('runs move the orders they print for', () => {
  it('the last handles an order needs make it done, and a reject takes it back', async () => {
    const handle = await newPart('Wand handle for the shelter');
    const order = await farm.t.orders.create(
      {
        name: 'Cat wands for the shelter',
        deadline: null,
        target: { kind: 'part', partId: handle, count: 4 },
        parts: [],
      },
      null,
    );
    const heard: string[] = [];
    farm.t.hooks.orderChanged.tapPromise('shelter', async ({ orderId }) => {
      heard.push(orderId);
    });
    const runId = await settledRun({
      yields: { [handle]: 4 },
      allocation: [{ orderId: order.id, partId: handle, count: 4 }],
      creditsOrders: true,
    });
    await farm.t.hooks.runChanged.promise({ runId, printerId: mittens });
    expect((await farm.t.orders.get(order.id))?.state).toBe('done');
    expect(heard).toContain(order.id);

    const answer = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [handle]: 1 },
    });
    expect(answer.statusCode).toBe(200);
    expect((await farm.t.orders.get(order.id))?.state).toBe('active');
    expect((await farm.t.orders.get(order.id))?.needs[0]).toMatchObject({ made: 3, left: 1 });
  });
});

describe('finishing a run that needs details', () => {
  it('keeps a needs_details run as good and clears the mark', async () => {
    const clip = await newPart('Cat wand clip D');
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId: null, partId: clip, count: 4 }] },
      { some: true },
    );
    expect(await detailsOf(runId)).toBe('needs_details');
    const answer = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rejects).toEqual({});
    expect(answer.json().details).toBeNull();
    // A second answer finds no mark.
    const again = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('no_details_mark');
  });

  it('two answers at once: one clears the mark, the other finds none', async () => {
    const clip = await newPart('Cat wand clip G');
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId: null, partId: clip, count: 4 }] },
      { some: true },
    );
    const answers = await Promise.all([
      send('POST', `/api/print-runs/${runId}/all-good`, operator),
      send('POST', `/api/print-runs/${runId}/all-good`, admin),
    ]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
  });

  it('clears check_rejects and keeps the rejects', async () => {
    const clip = await newPart('Cat wand clip E');
    const runId = await settledRun(
      { yields: { [clip]: 4 }, allocation: [{ orderId: null, partId: clip, count: 4 }] },
      { rejects: { [clip]: 1 } },
    );
    await farm.t.runs.setDetails(runId, 'check_rejects');
    const answer = await send('POST', `/api/print-runs/${runId}/all-good`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ details: null, rejects: { [clip]: 1 } });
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

/** A run that waits for its numbers, as a clear with "some rejected" leaves it. */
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
  });

  it('an empty row means no rejects: the runs keep none', async () => {
    const clip = await newPart('Recount empty clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 4)];
    const answer = await recount(operator, ids, []);
    expect(answer.statusCode).toBe(200);
    expect((answer.json() as Recounted).rows).toEqual([
      { partId: clip, filamentKey: NO_ROLES, printed: 10 },
    ]);
    for (const id of ids) expect(await detailsOf(id)).toBeNull();
  });

  it('a check_rejects run takes its share of a recount', async () => {
    const clip = await newPart('Recount landed clip');
    const checked = await settledRun(
      { source: 'printer', yields: { [clip]: 4 }, allocation: [] },
      { rejects: { [clip]: 1 } },
    );
    await farm.t.runs.setDetails(checked, 'check_rejects');
    const waiting = await waitingRun(clip, 4);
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

  it('two recounts of one pile at once write it once', async () => {
    const clip = await newPart('Recount twice clip');
    const ids = [await waitingRun(clip, 6), await waitingRun(clip, 6)];
    const rows = [{ partId: clip, filamentKey: NO_ROLES, rejected: 2 }];
    const answers = await Promise.all([
      recount(operator, ids, rows),
      recount(admin, ids.toReversed(), rows),
    ]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
  });
});

describe('the parts the printer skipped are a floor for the rejects', () => {
  it('a change of rejects below the skipped parts is refused and nothing changes', async () => {
    const clip = await newPart('Skipped floor clip');
    const runId = await settledRun(
      { yields: { [clip]: 6 }, allocation: [{ orderId: null, partId: clip, count: 6 }] },
      { rejects: { [clip]: 2 }, skipped: { partId: clip, count: 2 } },
    );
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
    const floor = await send('PUT', `/api/print-runs/${runId}/rejects`, operator, {
      rejects: { [clip]: 3 },
    });
    expect(floor.statusCode).toBe(200);
  });

  it('a recount keeps the skipped clip as a reject', async () => {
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
  });
});

describe('binding an external print to a plate version', () => {
  const MOUSE = 'mouse_v2.gcode';
  let whiskers: string;
  let whiskersSim: PrintFarm['sims'][number];

  /** A next version of a plate that prints `count` of `partId`; answers the version's id. */
  async function versionOf(plateId: string, partId: string, count: number): Promise<string> {
    const version = await farm.t.plates.addVersion(plateId, {
      yields: { [partId]: count },
      slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 12 }],
      bedTempC: 60,
      durationS: 2760,
    });
    return version.id;
  }

  /** A plate named `name` with a version that prints `count` of `partId`. */
  async function plateOf(
    name: string,
    partId: string,
    count = 4,
  ): Promise<{ plateId: string; versionId: string }> {
    const plate = await farm.t.plates.create({
      name,
      printerProfileId: farm.catTower,
      requiredTags: [],
    });
    return { plateId: plate.id, versionId: await versionOf(plate.id, partId, count) };
  }

  /**
   * A print nobody told the manager about: a run with no version that ended complete. `settled`
   * says its plate was cleared since, while the run knew no parts.
   */
  async function externalRun(
    change: { path?: string; settled: boolean; printerId?: string } = { settled: true },
  ): Promise<string> {
    const { t } = farm;
    const created = await t.runs.create(
      newRun({
        printerId: change.printerId ?? whiskers,
        printerName: 'Whiskers',
        versionId: null,
        source: 'external',
        path: change.path ?? MOUSE,
        state: 'printing',
      }),
    );
    await t.runs.setState(created.id, 'ended', t.clock.now(), { outcome: 'complete' });
    if (change.settled) await t.runs.markSettled(created.id, t.clock.now());
    return created.id;
  }

  const bind = (runId: string, session: string, payload: Record<string, unknown>) =>
    send('POST', `/api/print-runs/${runId}/bind`, session, payload);

  beforeAll(async () => {
    const printer = await farm.addPrinter('Whiskers', {}, undefined, (made) =>
      made.files.put(MOUSE, new Uint8Array(4)),
    );
    whiskers = printer.id;
    whiskersSim = printer.sim;
  });

  it('binding gives the run the version’s yields for no order', async () => {
    const mouse = await newPart('Laser mouse');
    const { versionId: version } = await plateOf('Laser mouse', mouse);
    const runId = await externalRun();
    const heard: string[] = [];
    farm.t.hooks.runChanged.tap('bind-test', ({ runId: id }) => void heard.push(id));
    const answer = await bind(runId, operator, { versionId: version });
    expect(answer.statusCode).toBe(200);
    expect(heard).toContain(runId);
    const run = answer.json();
    expect(run.versionId).toBe(version);
    expect(run.yields).toEqual({ [mouse]: 4 });
    expect(run.allocation).toMatchObject([{ orderId: null, partId: mouse, count: 4 }]);
    expect(run.settledAt).not.toBeNull();
    expect(run.details).toBeNull();
  });

  it('rejects at binding stay on the run', async () => {
    const mouse = await newPart('Laser mouse shell');
    const { versionId: version } = await plateOf('Laser mouse shell', mouse);
    const runId = await externalRun();
    const answer = await bind(runId, operator, { versionId: version, rejects: { [mouse]: 1 } });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rejects).toEqual({ [mouse]: 1 });
  });

  it('a run whose plate waits for a clear settles at the clear, once', async () => {
    const mouse = await newPart('Laser mouse tail');
    const { versionId: version } = await plateOf('Laser mouse tail', mouse);
    const runId = await externalRun({ settled: false });
    const answer = await bind(runId, operator, { versionId: version, rejects: { [mouse]: 1 } });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().settledAt).toBeNull();
    await farm.t.hooks.plateCleared.promise({
      printers: [{ id: whiskers, outcome: 'good' }],
      by: null,
      via: 'printer',
    });
    await until('the clear', async () => (await farm.t.runs.get(runId))?.settledAt !== null);
  });

  it('a bind that commits between the tracker’s read and its settle keeps its parts and rejects', async () => {
    const mouse = await newPart('Laser mouse ear');
    const { versionId: version } = await plateOf('Laser mouse ear', mouse);
    const runId = await externalRun({ settled: false });
    // The tracker read the run before the bind: no version, no lines.
    const stale = await farm.t.runs.get(runId);
    if (stale === null) throw new Error('The run is gone');
    const answer = await bind(runId, operator, { versionId: version, rejects: { [mouse]: 1 } });
    expect(answer.statusCode).toBe(200);
    const tracker = new RunTracker({
      ...farm.t,
      log: farm.t.app.log,
      onHookError: (error) => {
        throw error;
      },
    });
    await tracker.settleEnded(stale);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      settledAt: expect.any(Date),
      rejects: { [mouse]: 1 },
    });
  });

  it('binding three runs of mouse_v2.gcode at once', async () => {
    const mouse = await newPart('Laser mouse trio');
    const { versionId: version } = await plateOf('Laser mouse trio', mouse);
    // A printer of its own, so the earlier tests' prints of the file are not among the three.
    const socks = (
      await farm.addPrinter('Socks', {}, undefined, (made) =>
        made.files.put(MOUSE, new Uint8Array(4)),
      )
    ).id;
    const first = await externalRun({ printerId: socks, settled: true });
    const second = await externalRun({ printerId: socks, settled: true });
    const third = await externalRun({ printerId: socks, settled: true });
    const other = await externalRun({ printerId: socks, path: 'cube.gcode', settled: true });

    const options = await send('GET', `/api/print-runs/${third}/bind-options`, operator);
    expect(options.statusCode).toBe(200);
    expect(options.json().sameFile.map((run: { id: string }) => run.id)).toEqual([first, second]);

    const answer = await bind(third, operator, {
      versionId: version,
      alsoRunIds: [first, second],
    });
    expect(answer.statusCode).toBe(200);
    for (const id of [first, second, third]) {
      expect((await farm.t.runs.get(id))?.versionId).toBe(version);
    }
    expect((await farm.t.runs.get(other))?.versionId).toBeNull();
    // The runs bound along with the first carry the mark; the one a person picked does not.
    expect(await detailsOf(third)).toBeNull();
    expect(await detailsOf(first)).toBe('check_rejects');
    expect(await detailsOf(second)).toBe('check_rejects');
  });

  it('a run of another file in alsoRunIds is refused and nothing is bound', async () => {
    const mouse = await newPart('Laser mouse lid');
    const { versionId: version } = await plateOf('Laser mouse lid', mouse);
    const runId = await externalRun();
    const cube = await externalRun({ path: 'cube.gcode', settled: true });
    const refused = await bind(runId, operator, { versionId: version, alsoRunIds: [cube] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('run_not_same_file');
    expect((await farm.t.runs.get(runId))?.versionId).toBeNull();
    expect((await farm.t.runs.get(cube))?.versionId).toBeNull();
  });

  it('a version of a plate for another printer profile is refused and nothing is bound', async () => {
    const mouse = await newPart('Laser mouse tooth');
    const model = await farm.t.models.createModel({
      vendor: 'Whisker Works',
      name: 'Cat Tree',
      bed: { polygon: rectangleBed(180, 180), exclude: [], maxHeight: 200 },
    });
    const other = await farm.t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tree 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    });
    const plate = await farm.t.plates.create({
      name: 'Laser mouse tooth',
      printerProfileId: other.id,
      requiredTags: [],
    });
    const { id: filament } = await farm.t.colours.createProfile({
      name: 'Cat PLA White',
      printerProfileId: other.id,
      material: 'PLA',
    });
    const { id: version } = await farm.t.plates.addVersion(plate.id, {
      yields: { [mouse]: 4 },
      slots: [{ slot: 0, filamentProfileId: filament, grams: 12 }],
      bedTempC: 60,
      durationS: 2760,
    });
    const runId = await externalRun();
    const refused = await bind(runId, operator, { versionId: version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('plate_profile_mismatch');
    expect((await farm.t.runs.get(runId))?.versionId).toBeNull();
  });

  it('a run that has a version cannot be bound', async () => {
    const mouse = await newPart('Laser mouse leg');
    const { versionId: version } = await plateOf('Laser mouse leg', mouse);
    const runId = await externalRun();
    expect((await bind(runId, operator, { versionId: version })).statusCode).toBe(200);
    const again = await bind(runId, operator, { versionId: version });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('run_has_version');
    const managed = await settledRun({ yields: { [mouse]: 4 } });
    expect((await bind(managed, operator, { versionId: version })).statusCode).toBe(409);
    const options = await send('GET', `/api/print-runs/${runId}/bind-options`, operator);
    expect(options.statusCode).toBe(409);
  });

  it('the next print of the same file is a printer run with its version', async () => {
    const mouse = await newPart('Laser mouse ear');
    const { versionId: version } = await plateOf('Laser mouse ear', mouse);
    const runId = await externalRun();
    expect((await bind(runId, operator, { versionId: version })).statusCode).toBe(200);
    const records = await farm.t.printerFiles.forPrinter(whiskers);
    expect(records.find((record) => record.path === MOUSE)).toMatchObject({
      versionId: version,
      origin: 'bound',
      sizeBytes: 4,
    });
    whiskersSim.startPrint(MOUSE);
    await until('the next run', async () => (await farm.t.runs.open(whiskers)) !== null);
    expect(await farm.t.runs.open(whiskers)).toMatchObject({
      source: 'printer',
      versionId: version,
      path: MOUSE,
      yields: { [mouse]: 4 },
    });
    whiskersSim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.open(whiskers)) === null);
  });

  it('a binding is remembered only while the file is as it was', async () => {
    const mouse = await newPart('Laser mouse nose');
    const { versionId: version } = await plateOf('Laser mouse nose', mouse);
    const runId = await externalRun();
    expect((await bind(runId, operator, { versionId: version })).statusCode).toBe(200);
    whiskersSim.files.put(MOUSE, new Uint8Array(9));
    whiskersSim.startPrint(MOUSE);
    await until('the next run', async () => (await farm.t.runs.open(whiskers)) !== null);
    expect(await farm.t.runs.open(whiskers)).toMatchObject({ source: 'external', versionId: null });
    whiskersSim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.open(whiskers)) === null);
    whiskersSim.files.put(MOUSE, new Uint8Array(4));
  });

  it('binding needs prints.reject', async () => {
    const mouse = await newPart('Laser mouse button');
    const { versionId: version } = await plateOf('Laser mouse button', mouse);
    const runId = await externalRun();
    const refused = await bind(runId, viewer, { versionId: version });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
    expect((await send('GET', `/api/print-runs/${runId}/bind-options`, viewer)).statusCode).toBe(
      403,
    );
    expect((await farm.t.runs.get(runId))?.versionId).toBeNull();
    expect((await bind(runId, admin, { versionId: version })).statusCode).toBe(200);
  });

  it('rejects above the yield, an unknown version and an unknown run are refused', async () => {
    const mouse = await newPart('Laser mouse cable');
    const { versionId: version } = await plateOf('Laser mouse cable', mouse);
    const runId = await externalRun();
    const above = await bind(runId, operator, { versionId: version, rejects: { [mouse]: 5 } });
    expect(above.statusCode).toBe(400);
    expect(above.json().code).toBe('reject_above_yield');
    const unknown = await bind(runId, operator, {
      versionId: '00000000-0000-4000-8000-000000000000',
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('version_not_found');
    const gone = await bind('00000000-0000-4000-8000-000000000000', operator, {
      versionId: version,
    });
    expect(gone.statusCode).toBe(404);
    expect((await farm.t.runs.get(runId))?.versionId).toBeNull();
  });

  it('the options list the plates of the printer’s profile, the nearest name first', async () => {
    const FEATHERS = 'feather_clips_x12.gcode';
    const clip = await newPart('Feather clip D');
    const mouse = await newPart('Laser mouse board');
    const first = await plateOf('Feather clips x12', clip, 12);
    const latest = await versionOf(first.plateId, clip, 6);
    const mice = await plateOf('Laser mouse board', mouse);
    const run = await externalRun({ path: FEATHERS, settled: true });
    const sameFile = await externalRun({ path: FEATHERS, settled: false });

    const options = await send('GET', `/api/print-runs/${sameFile}/bind-options`, operator);
    expect(options.statusCode).toBe(200);
    const body = options.json();
    const names: string[] = body.plates.map((plate: { name: string }) => plate.name);
    expect(names[0]).toBe('Feather clips x12');
    expect(names).toContain('Laser mouse board');
    expect(names).not.toContain('Cat Tower 0.4');
    const feathers = body.plates[0];
    expect(feathers.latestVersionId).toBe(latest);
    expect(feathers.versions.map((version: { id: string }) => version.id)).toEqual([
      latest,
      first.versionId,
    ]);
    expect(feathers.versions[0].parts).toEqual([
      { partId: clip, partName: 'Feather clip D', count: 6 },
    ]);
    expect(feathers.versions[0]).toMatchObject({ durationS: 2760, historyS: null });
    expect(body.sameFile.map((entry: { id: string }) => entry.id)).toEqual([run]);
    // The proposal is for the nearest plate's latest version, and a version asked for replaces it.
    expect(body.proposal.versionId).toBe(latest);
    expect(body.proposal.allocation).toMatchObject([
      { orderId: null, partId: clip, count: 6, partName: 'Feather clip D' },
    ]);
    const asked = await send(
      'GET',
      `/api/print-runs/${sameFile}/bind-options?versionId=${mice.versionId}`,
      operator,
    );
    expect(asked.json().proposal).toMatchObject({
      versionId: mice.versionId,
      allocation: [{ orderId: null, partId: mouse, count: 4 }],
    });
  });
});
