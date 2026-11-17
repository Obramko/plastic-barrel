import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let farmId: string;
let luna: { id: string; name: string };
const sessions: Record<string, string> = {};
const userIds: Record<string, string> = {};

// The clock stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC.
const monday = (from: string, to: string) => [{ day: 1, from, to }];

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

/**
 * The names of the people whose private chats get a new notification about Luna that goes to the
 * people on site only.
 */
async function privateChats(): Promise<string[] | null | undefined> {
  const notification = await t.farm.announce('spool_replaced_question', null, undefined, {
    printer: luna,
  });
  const names = new Map(Object.entries(userIds).map(([name, id]) => [id, name]));
  return notification.privateChatIds?.map((id) => names.get(id) ?? id).sort();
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
  const created = await t.printers.create({
    adapter: 'moonraker',
    name: 'Luna',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
  });
  await t.farm.reload(created.id);
  luna = { id: created.id, name: created.name };
});

afterAll(async () => {
  await t?.close();
});

describe('private chats of printer notifications follow shifts (spec 4.8.9)', () => {
  it('a location without presence data reaches no private chat', async () => {
    expect(await privateChats()).toEqual([]);
  });

  it('the staffed hours are nobody’s shift', async () => {
    const hours = await t.app.inject({
      method: 'PUT',
      url: `/api/locations/${farmId}/hours`,
      cookies: { pb_session: sessions.whiskers as string },
      payload: { weekly: monday('00:00', '23:00') },
    });
    expect(hours.statusCode).toBe(200);
    expect(await privateChats()).toEqual([]);
  });

  it('reaches the people on shift and those just off it, not those still to come', async () => {
    await schedule('tiger', monday('01:00', '12:00'));
    // Nala's shift ended at 02:50; the default tolerance is 20 minutes.
    await schedule('nala', monday('01:00', '02:50'));
    await schedule('socks', monday('09:00', '17:00'));
    expect(await privateChats()).toEqual(['nala', 'tiger']);
  });

  it('counts the time after a shift with the person’s own tolerance', async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: sessions.nala as string },
      payload: { visitToleranceMin: 5 },
    });
    expect(await privateChats()).toEqual(['tiger']);
  });

  it('keeps the people a notification names', async () => {
    const named = await t.farm.announce(
      'print_block_set',
      null,
      { recipientIds: [userIds.socks as string], toGroupChats: false },
      { printer: luna },
    );
    expect(named.privateChatIds).toBeNull();
  });
});
