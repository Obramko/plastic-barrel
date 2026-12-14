import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * No greeting with nothing after it (no-empty-greeting spec). The clock of a test app stands at
 * Monday 2026-10-26T03:00:00Z and the farm's zone is UTC. Ann works 08:00 to 18:00. Whiskers is in
 * service and idle: the queues gave it nothing, and no visit is planned.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let t: TestApp;
let token: string;
let sim: MoonrakerSim;
let whiskers = '';

interface Message {
  address: string;
  state: string;
  ring: boolean;
  at: string | null;
  greeting: { head: string } | null;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function feed(address: string): Promise<Message[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Message[]).filter((message) => message.address === address);
}

/** Records a visit message sent to the chat, as a channel extension does. */
async function sent(address: string, message: Message): Promise<void> {
  const farmId = (await t.locations.default()).id;
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/telegram/messages',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      address,
      shelf: 'visit',
      state: message.state,
      locationId: farmId,
      printerIds: [],
      rang: message.ring,
      ref: String(Math.random()),
    },
  });
  expect(response.statusCode).toBe(201);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'purr-purr', ['admin']);
  const admin = await t.login('mittens', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token;

  const ann = await t.createUser('ann', 'meow-meow-meow', ['operator']);
  const farmId = (await t.locations.default()).id;
  await t.schedules.setPersonSchedule(
    ann.id,
    farmId,
    [{ day: 1, from: '08:00', to: '18:00' }] as never,
    t.clock.now(),
    [] as never,
  );
  const session = await t.login('ann', 'meow-meow-meow');
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: session },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: { channel: 'telegram', address: '4001', code: code.json().code, chatKind: 'private' },
  });
  expect(redeemed.statusCode).toBe(200);

  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  const printer = await t.printers.create({
    adapter: 'moonraker',
    name: 'Whiskers',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  whiskers = printer.id;
  await t.farm.reload(whiskers);
  await waitFor(() => t.farm.view(whiskers)?.needsCheck !== null, 'Whiskers online');
  await t.farm.clearNeedsCheck([whiskers], { userId: null, via: 'web' });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('a greeting with nothing after it', () => {
  it('is not sent when Ann’s shift begins on a farm that stands still', async () => {
    t.clock.advance(5 * HOUR);
    expect(t.clock.now().toISOString()).toBe('2026-10-26T08:00:00.000Z');
    expect(await feed('4001')).toEqual([]);
    t.clock.advance(5 * HOUR);
    expect(await feed('4001')).toEqual([]);
  });

  it('greets on her first message that carries a visit, by the time it goes out', async () => {
    t.clock.advance(40 * MINUTE);
    expect(t.clock.now().toISOString()).toBe('2026-10-26T13:40:00.000Z');
    sim.setFileMetadata('laser-mouse.gcode', { estimated_time: 41 * 60 });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(whiskers)?.remainingS === 40 * 60, 'the print ETA');
    const [message] = await feed('4001');
    expect(message).toMatchObject({ state: 'planned', greeting: { head: 'afternoon' } });
    expect(message?.at).not.toBeNull();
    await sent('4001', message as Message);
    t.clock.advance(5 * MINUTE);
    const [later] = await feed('4001');
    expect(later?.greeting?.head).toBe('afternoon');
  });
});
