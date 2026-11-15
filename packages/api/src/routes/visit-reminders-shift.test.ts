import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let extensionToken: string;
let farmId: string;
const sessions: Record<string, string> = {};
const userIds: Record<string, string> = {};

// The clock stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC.
const monday = (from: string, to: string) => [{ day: 1, from, to }];

async function link(username: string, address: string, chatKind: 'private' | 'group') {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: sessions[username] as string },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address, code: created.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

/** Sets the schedule through the API, so presence is announced and the stored inputs are dropped. */
async function schedule(username: string, weekly: object[]) {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/schedules/me/${farmId}`,
    cookies: { pb_session: sessions[username] as string },
    payload: { weekly },
  });
  expect(response.statusCode).toBe(200);
}

async function addresses(): Promise<string[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-reminders?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Array<{ address: string }>).map((reminder) => reminder.address).sort();
}

beforeAll(async () => {
  t = await createTestApp();
  for (const [username, password, role] of [
    ['whiskers', 'purr-purr', 'admin'],
    ['tiger', 'roar-roar', 'operator'],
    ['nala', 'purr-purr-purr', 'operator'],
    ['socks', 'meow-meow', 'operator'],
  ] as const) {
    userIds[username] = (await t.createUser(username, password, [role])).id;
    sessions[username] = await t.login(username, password);
  }
  farmId = (await t.locations.list())[0]?.id ?? '';
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: sessions.whiskers as string },
    payload: { name: 'telegram', permissions: ['channels.link'] },
  });
  extensionToken = token.json().token;
  await link('tiger', '6001', 'private');
  await link('nala', '6002', 'private');
  await link('socks', '6003', 'private');
  await link('whiskers', '-6004', 'group');
  await link('tiger', '-6005', 'group');

  // Luna waits for a check from 03:00, so every chat is due a reminder at once.
  const luna = await t.printers.create({
    adapter: 'moonraker',
    name: 'Luna',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
  });
  await t.printers.updateRuntime(luna.id, {
    mode: 'auto',
    needsCheck: { reason: 'print_failed' },
    everConnected: true,
    plateCleared: true,
    lastJobState: null,
    lastJobFile: null,
    lastKlippy: null,
    finishedAt: null,
    pause: null,
    manualBy: null,
    lastControlAt: null,
  });
  await t.farm.reload(luna.id);
});

afterAll(async () => {
  await t?.close();
});

describe('visit reminders and who is on shift', () => {
  it('a location without presence data reminds the group chats only', async () => {
    expect(await addresses()).toEqual(['-6004', '-6005']);
  });

  it('a visit of the staffed hours alone reaches the group chats only', async () => {
    const hours = await t.app.inject({
      method: 'PUT',
      url: `/api/locations/${farmId}/hours`,
      cookies: { pb_session: sessions.whiskers as string },
      payload: { weekly: monday('00:00', '23:00') },
    });
    expect(hours.statusCode).toBe(200);
    expect(await addresses()).toEqual(['-6004', '-6005']);
  });

  it('the group chats get one, and the people on shift or just off it get theirs', async () => {
    await schedule('tiger', monday('01:00', '12:00'));
    // Nala's shift ended at 02:50; the default tolerance is 20 minutes.
    await schedule('nala', monday('01:00', '02:50'));
    // Socks comes at 09:00.
    await schedule('socks', monday('09:00', '17:00'));
    const due = await addresses();
    expect(due.filter((address) => address.startsWith('-'))).toEqual(['-6004', '-6005']);
    expect(due).toContain('6001');
    expect(due).toContain('6002');
  });

  it('a person off shift gets no reminder', async () => {
    expect(await addresses()).not.toContain('6003');
  });

  it('a person whose shift ended within the tolerance still gets it', async () => {
    expect(await addresses()).toContain('6002');
    // With a tolerance of five minutes the ten that have passed are too many.
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: sessions.nala as string },
      payload: { visitToleranceMin: 5 },
    });
    expect(await addresses()).toEqual(['-6004', '-6005', '6001']);
  });

  it('during a clearing hold nobody is reminded', async () => {
    const by = { userId: userIds.whiskers as string, username: 'whiskers' };
    const endsAt = new Date(t.clock.now().getTime() + 30 * 60_000);
    await t.farm.setHold({ note: 'visitors on site', endsAt, by });
    expect(await addresses()).toEqual([]);
    t.clock.set(endsAt);
    expect(await addresses()).toEqual(['-6004', '-6005', '6001']);
  });

  it('a reminder still due hours later goes to who is on shift then', async () => {
    // Luna has waited since 03:00. Tiger's shift ended at 12:00, half an hour ago; Socks came at 09:00.
    t.clock.set(new Date('2026-10-26T12:30:00Z'));
    expect(await addresses()).toEqual(['-6004', '-6005', '6003']);
  });
});
