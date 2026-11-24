import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

/**
 * The scheduler's decisions over the API (M3 plan Task 7.5) and confirmations from a chat (Task
 * 7.6), on a running app with the old engine gone: nothing decides, so the decisions stay empty
 * and no start waits for a confirmation. Nothing reaches the printer.
 */
describe('scheduler routes', () => {
  let farm: PrintFarm;
  let mittens: { id: string; sim: PrintFarm['sims'][number] };
  let extensionToken: string;
  const sessions: Record<string, string> = {};

  const send = (user: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    farm.t.app.inject({
      method,
      url,
      cookies: { pb_session: sessions[user] as string },
      ...(payload === undefined ? {} : { payload }),
    });
  const confirmFrom = (address: string, body: object) =>
    farm.t.app.inject({
      method: 'POST',
      url: `/api/channel-links/telegram/${address}/printers/${mittens.id}/start-confirmation`,
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: body,
    });

  /** A print started at the printer ends, its plate waits, and someone clears it. */
  async function clearPlate() {
    mittens.sim.files.put('cat-toy.gcode', new TextEncoder().encode('G1 X1\n'));
    mittens.sim.startPrint('cat-toy.gcode');
    await until('the print', () => farm.t.farm.view(mittens.id)?.state === 'printing');
    mittens.sim.finishPrint('complete');
    await until('the plate waits', () => farm.t.farm.view(mittens.id)?.state === 'awaiting_clear');
    return send('socks', 'POST', '/api/printers/plate-cleared', { printers: [{ id: mittens.id }] });
  }

  async function link(username: string, address: string) {
    const created = await send(username, 'POST', '/api/channel-links/codes', {
      channel: 'telegram',
    });
    const redeemed = await farm.t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: { channel: 'telegram', address, code: created.json().code, chatKind: 'private' },
    });
    expect(redeemed.statusCode).toBe(200);
  }

  beforeAll(async () => {
    farm = await printFarm();
    const { t } = farm;
    // Socks may start and clear but not link filaments.
    await t.accounts.createRole('starter', {
      labels: { en: 'Starter' },
      permissions: ['printers.view', 'printers.operate', 'orders.view'],
    });
    for (const [username, role] of [
      ['whiskers', 'admin'],
      ['socks', 'starter'],
      ['nala', 'viewer'],
    ] as const) {
      await t.createUser(username, 'purr-purr-purr', [role]);
      sessions[username] = await t.login(username, 'purr-purr-purr');
    }
    const token = await send('whiskers', 'POST', '/api/tokens', {
      name: 'telegram',
      permissions: ['channels.link'],
    });
    extensionToken = token.json().token;
    await link('whiskers', '7001');
    await link('socks', '7002');
    mittens = await farm.addPrinter('Mittens');
  });

  afterAll(async () => {
    await farm?.close();
  });

  it('lists no decisions with the scheduler off', async () => {
    const response = await send('nala', 'GET', '/api/scheduler/decisions');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: 'off', decisions: [] });
  });

  it('the decision log is empty while nothing decided, and pages by printer', async () => {
    const response = await send(
      'nala',
      'GET',
      `/api/scheduler/decision-log?printerId=${mittens.id}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ entries: [] });
  });

  it('a confirmation needs printers.operate, and filaments.map to save the compatibility', async () => {
    const url = `/api/printers/${mittens.id}/start-confirmation`;
    expect((await send('nala', 'POST', url, {})).statusCode).toBe(403);
    expect((await send('socks', 'POST', url, { saveCompatibility: true })).statusCode).toBe(403);
  });

  it('a confirmation finds nothing waiting on the printer, and a printer that is not there', async () => {
    const response = await send(
      'socks',
      'POST',
      `/api/printers/${mittens.id}/start-confirmation`,
      {},
    );
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('nothing_to_confirm');
    const missing = await send(
      'socks',
      'POST',
      '/api/printers/00000000-0000-4000-8000-000000000000/start-confirmation',
      {},
    );
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('printer_not_found');
    expect(mittens.sim.printStarts).toEqual([]);
  });

  it('a chat confirms for its user: refused without filaments.map, and nothing waits', async () => {
    const denied = await confirmFrom('7002', { saveCompatibility: true });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('missing_permission');
    expect((await confirmFrom('7999', {})).json().code).toBe('link_not_found');
    const saved = await confirmFrom('7001', { saveCompatibility: true });
    expect(saved.statusCode).toBe(409);
    expect(saved.json().code).toBe('nothing_to_confirm');
  });

  it('plate cleared answers with no decisions', async () => {
    const response = await clearPlate();
    expect(response.statusCode).toBe(200);
    expect(response.json().decisions).toEqual([]);
  });

  it('the macro at the printer starts nothing', async () => {
    mittens.sim.emitConsole('// action:plastic_barrel_start_confirm');
    expect(mittens.sim.printStarts).toEqual([]);
  });
});
