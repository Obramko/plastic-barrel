import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let extensionToken: string;
const sessions: Record<string, string> = {};
let tiger: { id: string; sim: MoonrakerSim };

function send(method: 'POST' | 'PUT', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function link(username: string, address: string) {
  const created = await send('POST', '/api/channel-links/codes', sessions[username] as string, {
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

/** A press in the chat at `address`, as the bot reports it. */
const press = (method: 'POST' | 'PUT', address: string, path: string, payload?: unknown) =>
  farm.t.app.inject({
    method,
    url: `/api/channel-links/telegram/${address}/printers/${tiger.id}/${path}`,
    headers: { authorization: `Bearer ${extensionToken}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const view = () => farm.t.farm.view(tiger.id);

beforeAll(async () => {
  farm = await printFarm();
  for (const [username, password, role] of [
    ['whiskers', 'purr-purr', 'admin'],
    ['socks', 'meow-meow', 'operator'],
    ['nala', 'mew-mew-mew', 'viewer'],
  ] as const) {
    await farm.t.createUser(username, password, [role]);
    sessions[username] = await farm.t.login(username, password);
  }
  const token = await send('POST', '/api/tokens', sessions.whiskers as string, {
    name: 'telegram',
    permissions: ['channels.link'],
  });
  extensionToken = token.json().token;
  await link('socks', '7001');
  await link('nala', '7003');
  tiger = await farm.addPrinter('Tiger');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('printer control from a chat', () => {
  it('switches off the heaters and motors a printer with no print left on, and keeps its mode', async () => {
    await farm.t.farm.setMode(tiger.id, 'auto');
    tiger.sim.setSteppersEnabled(true);
    tiger.sim.setStatus({ extruder: { temperature: 180, target: 200, power: 0.5 } });
    await until('left on', () => view()?.snapshot.steppersEnabled === true);
    await until(
      'heat',
      () => view()?.snapshot.heaters.some((heater) => heater.target > 0) === true,
    );
    expect((await press('POST', '7003', 'switch-off')).statusCode).toBe(403);
    const off = await press('POST', '7001', 'switch-off');
    expect(off.statusCode).toBe(204);
    expect(tiger.sim.sentScripts).toEqual(expect.arrayContaining(['TURN_OFF_HEATERS', 'M84']));
    await until('off', () => view()?.snapshot.steppersEnabled === false);
    expect(view()?.mode).toBe('auto');
    expect((await press('POST', '7001', 'switch-off')).statusCode).toBe(204);
  });

  it('returns a printer to auto', async () => {
    await farm.t.farm.setMode(tiger.id, 'manual');
    expect((await press('PUT', '7003', 'mode', { mode: 'auto' })).statusCode).toBe(403);
    const back = await press('PUT', '7001', 'mode', { mode: 'auto' });
    expect(back.statusCode).toBe(200);
    expect(back.json().mode).toBe('auto');
  });
});
