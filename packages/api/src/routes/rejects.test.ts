import type { NewRun } from '@plastic-barrel/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let admin: string;
let viewer: string;
let mittens: string;
let versionId: string;
let plateId: string;
let partId: string;
let sim: PrintFarm['sims'][number];

const PATH = 'wand.gcode';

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

function printOf(at: Date): NewRun {
  return {
    printerId: mittens,
    printerName: 'Mittens',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'ended',
    yields: { [partId]: 4 },
    allocation: [{ orderId: null, partId, count: 4 }],
    slots: [{ slot: 0, spoolId: null, filamentId: '7', manual: null }],
    overrides: { block: null, overBudget: false },
    at,
  };
}

/** A print of four parts that ended complete, not settled. */
async function ended(): Promise<string> {
  farm.t.clock.advance(1_000);
  const at = farm.t.clock.now();
  const run = await farm.t.runs.create({
    ...printOf(at),
    ended: { outcome: 'complete', at },
  });
  return run.id;
}

async function rejected(count = 4): Promise<string> {
  const id = await ended();
  await farm.t.runs.settle(id, farm.t.clock.now(), {
    rejects: count === 0 ? {} : { [partId]: count },
  });
  return id;
}

type Reason = { id: string; key: string | null; name: string | null; archived: boolean };
const reasons = async (): Promise<Reason[]> =>
  (await send('GET', '/api/reject-reasons', viewer)).json();
const reasonOf = async (id: string) => (await farm.t.runs.get(id))?.rejectReasonId ?? null;

let bed: string;
let stringing: string;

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
  plateId = (await farm.t.plates.version(versionId))?.plateId ?? '';
  partId = (await farm.t.parts.create('Handle')).id;
  const printer = await farm.addPrinter('Mittens', {}, undefined, (made) =>
    made.files.put(PATH, new Uint8Array(4)),
  );
  mittens = printer.id;
  sim = printer.sim;
  const list = await reasons();
  bed = list[0]?.id ?? '';
  stringing = list[1]?.id ?? '';
});

beforeEach(async () => {
  await farm.t.database.db.deleteFrom('print_runs').execute();
});

afterAll(async () => {
  await farm?.close();
});

describe('the list of reasons', () => {
  it('is read by anyone signed in and changed with settings.manage', async () => {
    const list = await reasons();
    expect(list.map(({ key }) => key)).toEqual([
      'off_bed',
      'stringing',
      'layer_shift',
      'wrong_colour',
      'other',
    ]);
    const same = { reasons: list.map(({ id, name }) => ({ id, name })) };
    expect((await send('PUT', '/api/reject-reasons', operator, same)).statusCode).toBe(403);
    const changed = await send('PUT', '/api/reject-reasons', admin, {
      reasons: [...same.reasons, { name: '  Chewed by a cat ' }],
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().at(-1)).toMatchObject({ name: 'Chewed by a cat', archived: false });
    expect((await send('PUT', '/api/reject-reasons', admin, same)).json().at(-1)).toMatchObject({
      name: 'Chewed by a cat',
      archived: true,
    });
  });

  it('refuses an added reason without a name', async () => {
    const answer = await send('PUT', '/api/reject-reasons', admin, { reasons: [{ name: null }] });
    expect(answer.statusCode).toBe(400);
    const blank = await send('PUT', '/api/reject-reasons', admin, { reasons: [{ name: '  ' }] });
    expect(blank.statusCode).toBe(400);
  });
});

describe('the reason of a print', () => {
  it('is set alone after the clear, kept by a change of counts and gone with the last reject', async () => {
    const id = await rejected();
    const set = await send('PUT', `/api/print-runs/${id}/reject-reason`, operator, {
      reasonId: bed,
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().rejectReasonId).toBe(bed);

    const url = `/api/print-runs/${id}/rejects`;
    await send('PUT', url, operator, { rejects: { [partId]: 2 } });
    expect(await reasonOf(id)).toBe(bed);
    await send('PUT', url, operator, { rejects: { [partId]: 2 }, reasonId: stringing });
    expect(await reasonOf(id)).toBe(stringing);
    await send('PUT', url, operator, { rejects: {} });
    expect(await reasonOf(id)).toBeNull();
  });

  it('is refused without prints.reject, for a print with no rejects and off the list', async () => {
    const id = await rejected();
    const url = `/api/print-runs/${id}/reject-reason`;
    expect((await send('PUT', url, viewer, { reasonId: bed })).statusCode).toBe(403);
    const unknown = await send('PUT', url, operator, {
      reasonId: '00000000-0000-4000-8000-000000000000',
    });
    expect([unknown.statusCode, unknown.json().code]).toEqual([400, 'reject_reason_not_found']);
    const good = await rejected(0);
    const none = await send('PUT', `/api/print-runs/${good}/reject-reason`, operator, {
      reasonId: bed,
    });
    expect([none.statusCode, none.json().code]).toEqual([409, 'run_has_no_rejects']);
  });

  it('stays when it left the list and the counts change', async () => {
    const id = await rejected();
    await send('PUT', `/api/print-runs/${id}/reject-reason`, operator, { reasonId: stringing });
    const list = (await reasons()).filter(({ archived }) => !archived);
    const items = list.map(({ id: one, name }) => ({ id: one, name }));
    await send('PUT', '/api/reject-reasons', admin, {
      reasons: items.filter((item) => item.id !== stringing),
    });
    const kept = await send('PUT', `/api/print-runs/${id}/rejects`, operator, {
      rejects: { [partId]: 1 },
      reasonId: stringing,
    });
    expect(kept.statusCode).toBe(200);
    expect(await reasonOf(id)).toBe(stringing);
    await send('PUT', '/api/reject-reasons', admin, { reasons: items });
  });
});

describe('the reason given with a clear', () => {
  const clear = (session: string, body: Record<string, unknown>) =>
    send('POST', '/api/printers/plate-cleared', session, {
      printers: [{ id: mittens, ...body }],
    });

  /** A plate that waits with a print of four parts on it, as the printer reports it. */
  async function waiting(): Promise<string> {
    farm.t.clock.advance(1_000);
    const run = await farm.t.runs.create({
      ...printOf(farm.t.clock.now()),
      state: 'starting',
    });
    await farm.t.hooks.runChanged.promise({ runId: run.id, printerId: mittens });
    const state = async () => (await farm.t.runs.get(run.id))?.state;
    sim.startPrint(PATH);
    await until('the print', async () => (await state()) === 'printing');
    sim.finishPrint('complete');
    await until('its end', async () => (await state()) === 'ended');
    await until('the plate', () => farm.t.farm.view(mittens)?.state === 'awaiting_clear');
    return run.id;
  }

  it('is refused with an outcome that rejects nothing and for a reason off the list', async () => {
    const id = await ended();
    expect((await clear(operator, { runId: id, rejectReasonId: bed })).statusCode).toBe(400);
    const unknown = await clear(operator, {
      runId: id,
      outcome: 'all_rejected',
      rejectReasonId: '00000000-0000-4000-8000-000000000000',
    });
    expect([unknown.statusCode, unknown.json().code]).toEqual([400, 'reject_reason_not_found']);
    expect((await farm.t.runs.get(id))?.settledAt).toBeNull();
  });

  it('is kept with counted rejects, with all rejected and while the numbers are awaited', async () => {
    const counted = await waiting();
    await clear(operator, {
      runId: counted,
      outcome: 'rejects',
      rejects: { [partId]: 1 },
      rejectReasonId: bed,
    });
    expect(await reasonOf(counted)).toBe(bed);

    const all = await waiting();
    await clear(operator, { runId: all, outcome: 'all_rejected', rejectReasonId: stringing });
    expect(await reasonOf(all)).toBe(stringing);

    const later = await waiting();
    await clear(operator, { runId: later, outcome: 'some_rejected', rejectReasonId: bed });
    expect(await reasonOf(later)).toBe(bed);
  });

  it('is dropped when no part was rejected after all', async () => {
    const id = await waiting();
    await clear(operator, { runId: id, outcome: 'rejects', rejects: {}, rejectReasonId: bed });
    expect((await farm.t.runs.get(id))?.settledAt).not.toBeNull();
    expect(await reasonOf(id)).toBeNull();
  });
});

describe('the statistics', () => {
  it('count by reason, printer, plate and filament, for rejects.view', async () => {
    await rejected(0);
    const id = await rejected(4);
    await send('PUT', `/api/print-runs/${id}/reject-reason`, operator, { reasonId: bed });
    await rejected(2);
    const answer = await send('GET', '/api/reject-stats?days=7', viewer);
    expect(answer.statusCode).toBe(200);
    const group = { prints: 3, rejectedPrints: 2, parts: 12, rejected: 6 };
    const why = [
      { reasonId: bed, prints: 1, rejected: 4 },
      { reasonId: null, prints: 1, rejected: 2 },
    ];
    expect(answer.json()).toMatchObject({
      days: 7,
      ...group,
      reasons: why,
      printers: [{ id: mittens, name: 'Mittens', ...group, reasons: why }],
      plates: [{ id: plateId, ...group }],
      filaments: [{ id: '7', ...group }],
    });
    const listed = await send('GET', '/api/print-runs?rejected=true', viewer);
    expect(listed.json()).toHaveLength(2);
  });
});
