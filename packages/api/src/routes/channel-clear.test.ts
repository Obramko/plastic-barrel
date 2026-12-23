import type { SchedulerPlate } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let extensionToken: string;
const sessions: Record<string, string> = {};
const userIds: Record<string, string> = {};

type Cat = { id: string; sim: MoonrakerSim };
let mittens: Cat;
let whiskers: Cat;

function send(method: 'GET' | 'POST' | 'PUT', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = (id: string) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

async function link(username: string, address: string, chatKind: 'private' | 'group') {
  const created = await send('POST', '/api/channel-links/codes', sessions[username] as string, {
    channel: 'telegram',
  });
  const redeemed = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address, code: created.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

/** A press of a button in the chat at `address`, as the bot reports it. */
const clearFrom = (address: string, runId: string, body: Record<string, unknown>) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/runs/${runId}/clear`,
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: body,
  });

const spoolReplacedFrom = (address: string, printerId: string) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/printers/${printerId}/spool-replaced`,
    headers: { authorization: `Bearer ${extensionToken}` },
  });

const spoolKeptFrom = (address: string, printerId: string) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/printers/${printerId}/spool-kept`,
    headers: { authorization: `Bearer ${extensionToken}` },
  });

const bedEmptyFrom = (address: string, printerId: string) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/printers/${printerId}/bed-empty`,
    headers: { authorization: `Bearer ${extensionToken}` },
  });

/** Prints the plate once on the cat, to the end; the plate waits to be cleared. */
async function printed(cat: Cat): Promise<string> {
  farm.t.clock.advance(1000);
  const started = await send('POST', `/api/printers/${cat.id}/print`, sessions.socks as string, {
    versionId: plate.versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(started.statusCode).toBe(202);
  const runId: string = started.json().runId;
  await until('a bed target', () => (view(cat.id).snapshot.heaters[0]?.target ?? 0) > 0);
  cat.sim.heatUp();
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  cat.sim.finishPrint('complete');
  await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  await until('the plate waits', () => view(cat.id).state === 'awaiting_clear');
  farm.t.clock.advance(1000);
  return runId;
}

const LOADED = { filament: { material: 'PLA', colour: 'black', remainingG: 800 } };

const repeatNotifications = async (printerId: string) =>
  farm.t.database.db
    .selectFrom('notifications')
    .selectAll()
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'repeat_not_started')
    .execute();

/** The actions recorded on the printer, oldest first. */
const actionsOn = (printerId: string) =>
  farm.t.database.db
    .selectFrom('farm_actions')
    .selectAll()
    .where('printer_id', '=', printerId)
    .orderBy('at')
    .execute();

const startedVia = async (runId: string) =>
  (
    await farm.t.database.db
      .selectFrom('print_runs')
      .select('started_via')
      .where('id', '=', runId)
      .executeTakeFirstOrThrow()
  ).started_via;

beforeAll(async () => {
  farm = await printFarm();
  plate = await farm.plateOf('Wand handles');
  await farm.t.accounts.createRole('clearer', {
    labels: { en: 'Clearer' },
    permissions: ['printers.view', 'printers.operate'],
  });
  for (const [username, password, role] of [
    ['whiskers', 'purr-purr', 'admin'],
    ['socks', 'meow-meow', 'operator'],
    ['luna', 'mrrp-mrrp', 'clearer'],
    ['nala', 'mew-mew-mew', 'viewer'],
  ] as const) {
    const user = await farm.t.createUser(username, password, [role]);
    userIds[username] = user.id;
    sessions[username] = await farm.t.login(username, password);
  }
  const token = await send('POST', '/api/tokens', sessions.whiskers as string, {
    name: 'telegram',
    permissions: ['channels.link'],
  });
  extensionToken = token.json().token;
  await link('socks', '6001', 'private');
  await link('luna', '6002', 'private');
  await link('nala', '6003', 'private');
  await link('socks', '-6004', 'group');
  mittens = await farm.addPrinter('Mittens');
  whiskers = await farm.addPrinter('Whiskers');
  for (const cat of [mittens, whiskers]) {
    await send('PUT', `/api/printers/${cat.id}/filament`, sessions.socks as string, LOADED);
  }
  // A whole test server, four people and two printers: building the server compiles every route's
  // schemas, about two seconds of CPU, and several times that on a loaded machine.
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('clearing from a chat', () => {
  it('clears the plate as the person the chat is linked to', async () => {
    const runId = await printed(mittens);
    const response = await clearFrom('6001', runId, { outcome: 'good' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      printer: { id: mittens.id, name: 'Mittens', state: 'idle' },
      repeat: null,
    });
    expect((await farm.t.runs.get(runId))?.settledAt).not.toBeNull();
    // The start was the app's; the clear is the chat's, with the person and the run it waited on.
    expect(await startedVia(runId)).toBe('web');
    expect((await actionsOn(mittens.id)).at(-1)).toMatchObject({
      kind: 'plate_cleared',
      user_id: userIds.socks,
      via: 'bot',
      run_id: runId,
      printer_name: 'Mittens',
    });
  });

  it('a second press for the same run is stale and clears nothing', async () => {
    const runId = await printed(mittens);
    expect((await clearFrom('6001', runId, { outcome: 'good' })).statusCode).toBe(200);
    const again = await clearFrom('6001', runId, { outcome: 'good' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('stale_clear');
  });

  it('a run that does not exist is 404', async () => {
    const response = await clearFrom('6001', '00000000-0000-4000-8000-000000000000', {
      outcome: 'good',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('not_found');
  });

  it('a group chat is not one person and is refused', async () => {
    const runId = await printed(mittens);
    const response = await clearFrom('-6004', runId, { outcome: 'good' });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('link_not_found');
    expect(view(mittens.id).state).toBe('awaiting_clear');
    await clearFrom('6001', runId, { outcome: 'good' });
  });

  it('a person without printers.operate clears nothing', async () => {
    const runId = await printed(mittens);
    const response = await clearFrom('6003', runId, { outcome: 'good' });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('missing_permission');
    expect(view(mittens.id).state).toBe('awaiting_clear');
    await clearFrom('6001', runId, { outcome: 'good' });
  });

  it('a repeat needs prints.start, and nothing is cleared without it', async () => {
    const runId = await printed(mittens);
    const refused = await clearFrom('6002', runId, { outcome: 'repeat' });
    expect(refused.statusCode).toBe(403);
    expect(view(mittens.id).state).toBe('awaiting_clear');
    // The same person may clear without a repeat.
    expect((await clearFrom('6002', runId, { outcome: 'good' })).statusCode).toBe(200);
  });

  it('all rejected lands no parts and some rejected marks the run', async () => {
    const first = await printed(mittens);
    expect((await clearFrom('6001', first, { outcome: 'all_rejected' })).statusCode).toBe(200);
    const second = await printed(mittens);
    expect((await clearFrom('6001', second, { outcome: 'some_rejected' })).statusCode).toBe(200);
    await until(
      'the mark',
      async () => (await farm.t.runs.get(second))?.details === 'needs_details',
    );
  });

  it('all rejected and rejects need prints.reject, some rejected does not', async () => {
    const runId = await printed(mittens);
    for (const body of [
      { outcome: 'all_rejected' },
      { outcome: 'repair_all_rejected' },
      { outcome: 'rejects', rejects: { [farm.handle]: 1 } },
    ]) {
      const refused = await clearFrom('6002', runId, body);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe('missing_permission');
      expect(view(mittens.id).state).toBe('awaiting_clear');
    }
    expect((await clearFrom('6002', runId, { outcome: 'some_rejected' })).statusCode).toBe(200);
  });

  it('repair, all rejected sends the printer to repair with the reasons from the chat', async () => {
    const runId = await printed(mittens);
    const sent = await clearFrom('6001', runId, {
      outcome: 'repair_all_rejected',
      reasons: ['heating'],
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().printer).toMatchObject({
      mode: 'out_of_service',
      repair: { via: 'bot', reasons: ['heating'], note: null },
    });
    await farm.t.farm.setMode(mittens.id, 'auto');
    await farm.t.farm.clearNeedsCheck([mittens.id], { userId: null, via: 'web' });
  });

  it('rejects come with numbers, and only the outcome rejects takes them', async () => {
    const runId = await printed(mittens);
    const mixed = await clearFrom('6001', runId, { outcome: 'good', rejects: {} });
    expect(mixed.statusCode).toBe(400);
    expect(view(mittens.id).state).toBe('awaiting_clear');
    const counted = await clearFrom('6001', runId, {
      outcome: 'rejects',
      rejects: { [farm.handle]: 1 },
    });
    expect(counted.statusCode).toBe(200);
  });

  it('a repeat that cannot start answers why and tells the person who pressed', async () => {
    const runId = await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, sessions.socks as string, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const response = await clearFrom('6001', runId, { outcome: 'repeat' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      printer: { id: whiskers.id, state: 'idle' },
      repeat: { started: false, reasons: ['may_run_short'] },
    });
    const raised = await repeatNotifications(whiskers.id);
    // The admin is a dispatcher, so hears of it too (notifications plan R7).
    expect(raised.at(-1)?.recipient_ids).toEqual([userIds.socks, userIds.whiskers]);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, sessions.socks as string, LOADED);
  });

  it('a repeat that starts answers with the new run', async () => {
    const runId = await printed(mittens);
    const response = await clearFrom('6001', runId, { outcome: 'repeat' });
    expect(response.statusCode).toBe(200);
    expect(response.json().repeat).toMatchObject({ started: true });
    const repeatId: string = response.json().repeat.runId;
    expect(await startedVia(repeatId)).toBe('bot');
    await until('a bed target', () => (view(mittens.id).snapshot.heaters[0]?.target ?? 0) > 0);
    mittens.sim.heatUp();
    await until('the repeat', async () => (await farm.t.runs.get(repeatId))?.state === 'printing');
    mittens.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(repeatId))?.state === 'ended');
    await until('the plate waits', () => view(mittens.id).state === 'awaiting_clear');
    await farm.t.farm.clearPlates([mittens.id], { userId: null, via: 'web' });
    // Two whole prints on a simulated printer, twice the work of any other test here: up to three
    // seconds with the CPU busy and past five in a full run of every test. A test cut short leaves
    // the printer printing, and the next test's print is refused with 409.
  }, 15_000);
});

describe('rejects given with a clear on the printers route', () => {
  const clearWeb = (session: string, printers: Array<Record<string, unknown>>) =>
    send('POST', '/api/printers/plate-cleared', session, { printers });

  it('all rejected and rejects need prints.reject, and a refusal clears nothing', async () => {
    const first = await printed(mittens);
    const second = await printed(whiskers);
    const luna = sessions.luna as string;
    const refused = await clearWeb(luna, [
      { id: mittens.id, runId: first, outcome: 'some_rejected' },
      { id: whiskers.id, runId: second, outcome: 'all_rejected' },
    ]);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
    const counted = await clearWeb(luna, [
      { id: mittens.id, runId: first, outcome: 'rejects', rejects: { [farm.handle]: 1 } },
    ]);
    expect(counted.statusCode).toBe(403);
    expect(view(mittens.id).state).toBe('awaiting_clear');
    expect(view(whiskers.id).state).toBe('awaiting_clear');
    // The operator holds prints.reject, and some rejected needs only printers.operate.
    expect(
      (
        await clearWeb(sessions.socks as string, [
          { id: whiskers.id, runId: second, outcome: 'all_rejected' },
        ])
      ).statusCode,
    ).toBe(200);
    expect(
      (await clearWeb(luna, [{ id: mittens.id, runId: first, outcome: 'some_rejected' }]))
        .statusCode,
    ).toBe(200);
    expect((await actionsOn(mittens.id)).at(-1)).toMatchObject({
      kind: 'plate_cleared',
      user_id: userIds.luna,
      via: 'web',
      run_id: first,
    });
  });
});

describe('spool replaced from a chat', () => {
  it('counts the filament as full, as the printer route does', async () => {
    await send('PUT', `/api/printers/${mittens.id}/filament`, sessions.socks as string, {
      filament: { material: 'PLA', colour: 'black', remainingG: 30 },
    });
    const response = await spoolReplacedFrom('6001', mittens.id);
    expect(response.statusCode).toBe(200);
    expect(response.json().spool.remainingG).toBeGreaterThan(30);
    expect((await actionsOn(mittens.id)).at(-1)).toMatchObject({
      kind: 'spool_replaced',
      user_id: userIds.socks,
      via: 'bot',
    });
  });

  it('answers a printer with no known filament the way the printer route does', async () => {
    const bare = await farm.addPrinter('Socks');
    const response = await spoolReplacedFrom('6001', bare.id);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('no_filament_known');
  });

  it('an unknown printer is 404', async () => {
    const response = await spoolReplacedFrom('6001', '00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
  });

  it('a group chat and a person without printers.operate change nothing', async () => {
    expect((await spoolReplacedFrom('-6004', mittens.id)).statusCode).toBe(404);
    expect((await spoolReplacedFrom('6003', mittens.id)).statusCode).toBe(403);
  });
});

describe('the rejects of a run that waits for details, from a chat', () => {
  const rejectsFrom = (address: string, runId: string, rejects: Record<string, number>) =>
    farm.t.app.inject({
      method: 'PUT',
      url: `/api/channel-links/telegram/${address}/runs/${runId}/rejects`,
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: { rejects },
    });

  /** A plate cleared with "Some rejected" on Whiskers: the run waits for the numbers. */
  async function waitingForDetails(): Promise<string> {
    const runId = await printed(whiskers);
    expect((await clearFrom('6001', runId, { outcome: 'some_rejected' })).statusCode).toBe(200);
    await until('the mark', async () => (await farm.t.runs.get(runId))?.details !== null);
    return runId;
  }

  const detailsNotifications = () =>
    farm.t.database.db
      .selectFrom('notifications')
      .select(['closed_at', 'closed_reason'])
      .where('printer_id', '=', whiskers.id)
      .where('kind', '=', 'run_needs_details')
      .execute();

  it('gives the run its rejects as the chat’s person and closes the question', async () => {
    const runId = await waitingForDetails();
    await until('the question', async () =>
      (await detailsNotifications()).some((row) => row.closed_at === null),
    );
    const response = await rejectsFrom('6001', runId, { [farm.handle]: 1 });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: runId, details: null });
    const run = await farm.t.runs.get(runId);
    expect(run?.details).toBeNull();
    expect(run?.rejects).toEqual({ [farm.handle]: 1 });
    expect((await detailsNotifications()).every((row) => row.closed_at !== null)).toBe(true);
    expect((await detailsNotifications()).at(-1)?.closed_reason).toBe('details_entered');
  });

  it('two runs that wait on one printer get a question each, and each closes with its own numbers', async () => {
    const first = await waitingForDetails();
    const second = await waitingForDetails();
    const open = () =>
      farm.t.database.db
        .selectFrom('notifications')
        .select(['run_id', 'closed_reason'])
        .where('printer_id', '=', whiskers.id)
        .where('kind', '=', 'run_needs_details')
        .where('closed_at', 'is', null)
        .execute();
    await until('both questions', async () => (await open()).length === 2);
    expect((await open()).map((row) => row.run_id).sort()).toEqual([first, second].sort());
    expect((await rejectsFrom('6001', second, { [farm.handle]: 1 })).statusCode).toBe(200);
    expect((await open()).map((row) => row.run_id)).toEqual([first]);
    expect((await rejectsFrom('6001', first, {})).statusCode).toBe(200);
    expect(await open()).toEqual([]);
  });

  it('a run whose numbers were given elsewhere already is refused and keeps them', async () => {
    const runId = await waitingForDetails();
    expect((await rejectsFrom('6001', runId, { [farm.handle]: 2 })).statusCode).toBe(200);
    const again = await rejectsFrom('6001', runId, { [farm.handle]: 1 });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('no_details_mark');
    expect((await farm.t.runs.get(runId))?.rejects).toEqual({ [farm.handle]: 2 });
  });

  it('needs prints.reject and a person, and checks the numbers as the app does', async () => {
    const runId = await waitingForDetails();
    expect((await rejectsFrom('6002', runId, { [farm.handle]: 1 })).statusCode).toBe(403);
    expect((await rejectsFrom('-6004', runId, { [farm.handle]: 1 })).statusCode).toBe(404);
    const above = await rejectsFrom('6001', runId, { [farm.handle]: 99 });
    expect(above.statusCode).toBe(400);
    expect(above.json().code).toBe('reject_above_yield');
    expect((await farm.t.runs.get(runId))?.details).toBe('needs_details');
    const unknown = await rejectsFrom('6001', '00000000-0000-4000-8000-000000000000', {});
    expect(unknown.statusCode).toBe(404);
    await rejectsFrom('6001', runId, {});
  });
});

describe('"No" to "Spool replaced?" from a chat (spec 4.5.16)', () => {
  it('closes the question, as the printer route does, for a linked person who may operate', async () => {
    expect((await spoolKeptFrom('6001', mittens.id)).json().code).toBe('no_spool_question');
    await farm.t.farm.askSpoolReplaced(mittens.id, null);
    expect((await spoolKeptFrom('-6004', mittens.id)).statusCode).toBe(404);
    expect((await spoolKeptFrom('6003', mittens.id)).statusCode).toBe(403);
    const response = await spoolKeptFrom('6001', mittens.id);
    expect(response.statusCode).toBe(200);
    expect(response.json().spoolQuestion).toBeNull();
  });
});

describe('"The bed is empty, print" from a chat (empty bed check spec)', () => {
  it('confirms the check of a held start alone, for a linked person who may operate', async () => {
    expect((await bedEmptyFrom('6001', mittens.id)).json().code).toBe('check_not_waiting');
    await farm.t.farm.latchNeedsCheck(mittens.id, 'print_failed');
    expect((await bedEmptyFrom('6001', mittens.id)).statusCode).toBe(409);
    expect(view(mittens.id).needsCheck).toEqual({ reason: 'print_failed' });
    await farm.t.farm.clearNeedsCheck([mittens.id], { userId: null, via: 'web' });

    await farm.t.farm.latchNeedsCheck(mittens.id, 'bed_not_empty');
    expect((await bedEmptyFrom('-6004', mittens.id)).statusCode).toBe(404);
    expect((await bedEmptyFrom('6003', mittens.id)).statusCode).toBe(403);
    farm.t.clock.advance(1000);
    const response = await bedEmptyFrom('6001', mittens.id);
    expect(response.statusCode).toBe(200);
    expect(response.json().needsCheck).toBeNull();
    expect((await actionsOn(mittens.id)).at(-1)).toMatchObject({
      kind: 'check_confirmed',
      user_id: userIds.socks,
      via: 'bot',
    });
  });
});
