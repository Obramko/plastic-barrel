import { builtinRole } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let extensionToken: string;
const sessions: Record<string, string> = {};
const userIds: Record<string, string> = {};
const MIN = 60_000;
let tigerId: string;

const at = (time: string) => `2026-10-26T${time}.000Z`;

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

const asUser = (username: string, method: 'POST' | 'DELETE', url = '/api/visit/on-my-way') =>
  t.app.inject({ method, url, cookies: { pb_session: sessions[username] as string } });

const forChat = (address: string, method: 'POST' | 'DELETE') =>
  t.app.inject({
    method,
    url: `/api/channel-links/telegram/${address}/on-my-way`,
    headers: { authorization: `Bearer ${extensionToken}` },
  });

const visit = async (username = 'pumpkin') =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: sessions[username] as string },
    })
  ).json().locations[0].plan;

type VisitMessage = {
  address: string;
  state: string;
  you: boolean;
  onMyWay: { username: string } | null;
};

/** The visit message each chat shows (notifications design 5), by chat address. */
async function messages(): Promise<VisitMessage[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-messages?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as VisitMessage[]).sort((a, b) => a.address.localeCompare(b.address));
}

beforeAll(async () => {
  t = await createTestApp();
  // Operators who may not say someone else's presence: the built-in operator holds presence.report.
  await t.accounts.createRole('shift_cats', {
    labels: { en: 'Shift cats' },
    permissions: (builtinRole('operator')?.permissions ?? []).filter(
      (permission) => permission !== 'presence.report',
    ),
  });
  for (const [username, password, role] of [
    ['whiskers', 'purr-purr', 'admin'],
    ['socks', 'meow-meow', 'shift_cats'],
    ['mittens', 'mrrp-mrrp', 'shift_cats'],
    ['pumpkin', 'prrr-prrr', 'viewer'],
  ] as const) {
    const user = await t.createUser(username, password, [role]);
    userIds[username] = user.id;
    sessions[username] = await t.login(username, password);
  }
  // Socks and mittens are on shift all Monday (the farm's zone is UTC), so their private chats are
  // reminded; pumpkin cannot operate printers, so never is, and the group chat always is.
  const farmId = (await t.locations.list())[0]?.id ?? '';
  for (const username of ['socks', 'mittens']) {
    await t.schedules.setPersonSchedule(
      userIds[username] as string,
      farmId,
      [{ day: 1, from: '00:00', to: '23:59' }],
      t.clock.now(),
    );
  }
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: sessions.whiskers as string },
    payload: { name: 'telegram', permissions: ['channels.link'] },
  });
  extensionToken = token.json().token;
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: sessions.whiskers as string },
    payload: { onMyWayTimeoutMin: 45 },
  });
  await link('socks', '5001', 'private');
  await link('mittens', '5002', 'private');
  await link('socks', '-5003', 'group');
  await link('pumpkin', '5004', 'private');

  // Tiger points nowhere and waits for a check from 03:00, so every chat is reminded at once.
  const tiger = await t.printers.create({
    adapter: 'moonraker',
    name: 'Tiger',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
  });
  await t.printers.updateRuntime(tiger.id, {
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
    restartAfterPrint: null,
    filamentOut: false,
    filamentOutTool: null,
    emptied: null,
    repair: null,
  });
  await t.farm.reload(tiger.id);
  tigerId = tiger.id;
});

afterAll(async () => {
  await t?.close();
});

describe('POST and DELETE /api/visit/on-my-way', () => {
  it('records the signed-in person as on the way for the farm’s timeout', async () => {
    const response = await asUser('socks', 'POST');
    expect(response.statusCode).toBe(200);
    const onMyWay = {
      locationId: expect.any(String),
      userId: userIds.socks,
      username: 'socks',
      since: at('03:00:00'),
      until: at('03:45:00'),
      setBy: null,
      kind: 'going',
      callAt: null,
    };
    expect(response.json()).toEqual({ onMyWay });
    expect((await visit()).onMyWay).toEqual(onMyWay);
  });

  it('needs printers.operate to answer, but taking it back needs none', async () => {
    expect((await asUser('pumpkin', 'POST')).statusCode).toBe(403);
    // Pumpkin is not on the way, so there is nothing to take back.
    expect((await asUser('pumpkin', 'DELETE')).statusCode).toBe(404);
  });

  it('lets only the person on the way take it back', async () => {
    expect((await asUser('mittens', 'DELETE')).statusCode).toBe(404);
    expect((await visit()).onMyWay?.username).toBe('socks');
    expect((await asUser('socks', 'DELETE')).statusCode).toBe(204);
    expect((await visit()).onMyWay).toBeNull();
    expect((await asUser('socks', 'DELETE')).statusCode).toBe(404);
  });
});

describe('POST and DELETE /api/channel-links/{channel}/{address}/on-my-way', () => {
  it('answers for the linked chat’s user', async () => {
    t.clock.advance(5 * MIN);
    const response = await forChat('5002', 'POST');
    expect(response.statusCode).toBe(200);
    expect(response.json().onMyWay).toMatchObject({
      userId: userIds.mittens,
      username: 'mittens',
      since: at('03:05:00'),
      until: at('03:50:00'),
    });
    const stored = await t.database.db
      .selectFrom('on_my_way')
      .select('via')
      .where('ended_at', 'is', null)
      .executeTakeFirstOrThrow();
    expect(stored.via).toBe('bot');
  });

  it('refuses a chat whose user cannot operate printers, an unknown chat and a group', async () => {
    expect((await forChat('5004', 'POST')).statusCode).toBe(403);
    expect((await forChat('5999', 'POST')).statusCode).toBe(404);
    // A group is not one person: it would answer for whoever linked it.
    const group = await forChat('-5003', 'POST');
    expect(group.statusCode).toBe(404);
    expect(group.json().code).toBe('link_not_found');
    expect((await forChat('-5003', 'DELETE')).statusCode).toBe(404);
    expect((await visit()).onMyWay?.username).toBe('mittens');
  });

  it('is only for channel extensions', async () => {
    const response = await asUser('socks', 'POST', '/api/channel-links/telegram/5001/on-my-way');
    expect(response.statusCode).toBe(403);
  });

  it('tells the others who is on the way, and that person that they are', async () => {
    const shown = await messages();
    expect(shown.map((m) => [m.address, m.state, m.you, m.onMyWay?.username])).toEqual([
      ['-5003', 'on_the_way', false, 'mittens'],
      ['5001', 'on_the_way', false, 'mittens'],
      ['5002', 'on_the_way', true, 'mittens'],
    ]);
    // Socks took theirs back at once, which counts as no miss.
    expect(t.farm.lastMissedAt()).toBeNull();
  });

  it('cancels only for the person on the way, and then reminds everyone again', async () => {
    t.clock.advance(5 * MIN);
    expect((await forChat('5001', 'DELETE')).statusCode).toBe(404);
    expect((await forChat('5002', 'DELETE')).statusCode).toBe(204);
    const shown = await messages();
    expect(shown.map((m) => [m.address, m.state, m.onMyWay])).toEqual([
      ['-5003', 'time_to_go', null],
      ['5001', 'time_to_go', null],
      ['5002', 'time_to_go', null],
    ]);
    expect(t.farm.lastMissedAt()).toEqual(new Date(at('03:10:00')));
  });

  it('reminds everyone again when the person on the way does not come in time', async () => {
    t.clock.advance(5 * MIN);
    await forChat('5001', 'POST');
    t.clock.advance(44 * MIN);
    expect((await messages()).map((m) => m.state)).toEqual(Array(3).fill('on_the_way'));
    expect(t.farm.lastMissedAt()).toEqual(new Date(at('03:10:00')));
    t.clock.advance(MIN);
    await t.farm.expireOnMyWay();
    expect((await messages()).map((m) => [m.state, m.onMyWay])).toEqual(
      Array(3).fill(['time_to_go', null]),
    );
    expect(t.farm.lastMissedAt()).toEqual(new Date(at('04:00:00')));
  });
});

describe('taking it back after losing printers.operate', () => {
  it('lets the person on the way take back their answer from the web and from a chat', async () => {
    const socks = userIds.socks as string;
    await asUser('socks', 'POST');
    await t.accounts.setUserRoles(socks, ['viewer']);
    expect((await asUser('socks', 'DELETE')).statusCode).toBe(204);

    await t.accounts.setUserRoles(socks, ['shift_cats']);
    await forChat('5001', 'POST');
    await t.accounts.setUserRoles(socks, ['viewer']);
    expect((await forChat('5001', 'DELETE')).statusCode).toBe(204);
    expect((await visit()).onMyWay).toBeNull();
    // Answering still needs the permission.
    expect((await forChat('5001', 'POST')).statusCode).toBe(403);
    await t.accounts.setUserRoles(socks, ['shift_cats']);
  });
});

describe('for someone else', () => {
  const forUser = (username: string, method: 'POST' | 'DELETE', who: string) =>
    asUser(username, method, `/api/visit/on-my-way?userId=${userIds[who]}`);

  it('needs presence.report, and records who said it', async () => {
    expect((await forUser('socks', 'POST', 'mittens')).statusCode).toBe(403);
    const response = await forUser('whiskers', 'POST', 'mittens');
    expect(response.statusCode).toBe(200);
    expect(response.json().onMyWay).toMatchObject({
      userId: userIds.mittens,
      username: 'mittens',
      setBy: { userId: userIds.whiskers, username: 'whiskers' },
    });
    expect((await visit()).onMyWay).toMatchObject({
      username: 'mittens',
      setBy: { username: 'whiskers' },
    });
    // The visit message takes it as Mittens's own answer.
    expect((await messages()).map((m) => [m.address, m.you])).toEqual([
      ['-5003', false],
      ['5001', false],
      ['5002', true],
    ]);
  });

  it('refuses a person who cannot operate printers, and an unknown one', async () => {
    const pumpkin = await forUser('whiskers', 'POST', 'pumpkin');
    expect(pumpkin.statusCode).toBe(400);
    const unknown = await asUser(
      'whiskers',
      'POST',
      '/api/visit/on-my-way?userId=00000000-0000-4000-8000-000000000000',
    );
    expect(unknown.json().code).toBe('user_not_found');
  });

  it('takes it back for them with presence.report only', async () => {
    expect((await forUser('socks', 'DELETE', 'mittens')).statusCode).toBe(403);
    expect((await forUser('whiskers', 'DELETE', 'mittens')).statusCode).toBe(204);
    expect((await visit()).onMyWay).toBeNull();
  });
});

describe('with no visit due or planned', () => {
  it('puts nobody on the way, from the web or from a chat', async () => {
    await t.farm.clearNeedsCheck([tigerId], { userId: null, via: 'web' });
    expect((await visit()).next).toBeNull();
    for (const response of [await asUser('socks', 'POST'), await forChat('5001', 'POST')]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('no_visit_planned');
    }
    expect((await visit()).onMyWay).toBeNull();
  });
});
