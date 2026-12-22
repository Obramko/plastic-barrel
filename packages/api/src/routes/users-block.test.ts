import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let adminId: string;
let locationId: string;
/** A token of the admin's that links chats, as a bot has. */
let bot: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  locationId = t.farm.locations()[0]?.id as string;
  bot = await tokenOf(admin, 'telegram', ['channels.link']);
  // A printer that waits for a check calls people for a visit.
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
});

afterAll(async () => {
  await t?.close();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function call(cookie: string, method: Method, url: string, payload?: Record<string, unknown>) {
  const cookies = { pb_session: cookie };
  return payload === undefined
    ? t.app.inject({ method, url, cookies })
    : t.app.inject({ method, url, payload, cookies });
}

function asBot(method: Method, url: string, payload?: Record<string, unknown>) {
  const headers = { authorization: `Bearer ${bot}` };
  return payload === undefined
    ? t.app.inject({ method, url, headers })
    : t.app.inject({ method, url, payload, headers });
}

async function tokenOf(cookie: string, name: string, permissions: string[]): Promise<string> {
  const created = await call(cookie, 'POST', '/api/tokens', { name, permissions });
  expect(created.statusCode).toBe(201);
  return created.json().token;
}

async function linkCode(cookie: string): Promise<string> {
  const created = await call(cookie, 'POST', '/api/channel-links/codes', { channel: 'telegram' });
  return created.json().code;
}

async function link(
  cookie: string,
  address: string,
  chat: { chatKind?: 'private' | 'group'; actor?: string; title?: string } = {},
) {
  const redeemed = await asBot('POST', '/api/channel-links/redeem', {
    channel: 'telegram',
    address,
    code: await linkCode(cookie),
    ...chat,
  });
  expect(redeemed.statusCode).toBe(200);
}

const block = (id: string, cookie = admin) => call(cookie, 'POST', `/api/users/${id}/block`);
const unblock = (id: string) => call(admin, 'POST', `/api/users/${id}/unblock`);
const linkedAddresses = async (): Promise<string[]> =>
  (await asBot('GET', '/api/channel-links?channel=telegram'))
    .json()
    .map((one: { address: string }) => one.address);

describe('blocking a user', () => {
  it('shows who is blocked and gives everything back but the sessions', async () => {
    const mina = await t.createUser('mina', 'meow-meow', ['operator']);
    const blocked = await block(mina.id);
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json()).toMatchObject({
      id: mina.id,
      roles: ['operator'],
      permissions: [],
      blockedAt: t.clock.now().toISOString(),
    });
    const again = await block(mina.id);
    expect(again.json().blockedAt).toBe(blocked.json().blockedAt);

    const free = await unblock(mina.id);
    expect(free.statusCode).toBe(200);
    expect(free.json().blockedAt).toBeNull();
    expect(free.json().permissions).toContain('printers.operate');
    await expect(t.login('mina', 'meow-meow')).resolves.toEqual(expect.any(String));
  });

  it('ends the sessions at once and refuses the password like a wrong one', async () => {
    const tom = await t.createUser('tom', 'meow-meow', ['viewer']);
    const session = await t.login('tom', 'meow-meow');
    await block(tom.id);
    expect((await call(session, 'GET', '/api/auth/me')).statusCode).toBe(401);
    const signIn = (password: string) =>
      t.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'tom', password },
      });
    const right = await signIn('meow-meow');
    const wrong = await signIn('hiss-hiss');
    expect(right.statusCode).toBe(401);
    expect(right.json()).toEqual(wrong.json());
    await unblock(tom.id);
    // The old session does not come back.
    expect((await call(session, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('refuses the API tokens until the user is unblocked', async () => {
    const socks = await t.createUser('socks', 'meow-meow', ['manager']);
    const token = await tokenOf(await t.login('socks', 'meow-meow'), 'board', ['printers.view']);
    const read = () =>
      t.app.inject({
        method: 'GET',
        url: '/api/printers',
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await read()).statusCode).toBe(200);
    await block(socks.id);
    expect((await read()).statusCode).toBe(401);
    await unblock(socks.id);
    expect((await read()).statusCode).toBe(200);
  });

  it('stops the private chat and the codes, and keeps the group chat', async () => {
    const luna = await t.createUser('luna', 'meow-meow', ['operator']);
    const session = await t.login('luna', 'meow-meow');
    await link(session, '7001', { actor: '7001' });
    await link(session, '-7002', { chatKind: 'group', title: 'Night cats' });
    const code = await linkCode(session);
    await block(luna.id);

    expect(await linkedAddresses()).toEqual(['-7002']);
    const group = (await asBot('GET', '/api/channel-links?channel=telegram')).json()[0];
    // A group keeps hearing of failed prints when the person who linked it left.
    expect(group.permissions).toContain('notifications.view');
    const going = await asBot('POST', '/api/channel-links/telegram/7001/on-my-way');
    expect(going.statusCode).toBe(404);
    expect(going.json().code).toBe('link_not_found');
    // Their press in the group is refused too.
    const pressed = await asBot('POST', '/api/channel-links/telegram/-7002/on-my-way?actor=7001');
    expect(pressed.statusCode).toBe(404);
    const redeemed = await asBot('POST', '/api/channel-links/redeem', {
      channel: 'telegram',
      address: '7003',
      code,
    });
    expect(redeemed.json().code).toBe('invalid_link_code');

    await unblock(luna.id);
    expect(await linkedAddresses()).toEqual(['7001', '-7002']);
  });

  it('keeps the visit messages of a group a blocked person linked', async () => {
    const boots = await t.createUser('boots', 'meow-meow', ['operator']);
    await link(await t.login('boots', 'meow-meow'), '-7100', { chatKind: 'group' });
    await block(boots.id);
    const messages = await asBot('GET', '/api/channel-links/visit-messages?channel=telegram');
    expect(messages.json().map((one: { address: string }) => one.address)).toContain('-7100');
  });

  it('keeps the group a blocked person linked to the location it follows', async () => {
    const biscuit = await t.createUser('biscuit', 'meow-meow', ['operator']);
    await link(await t.login('biscuit', 'meow-meow'), '-7150', { chatKind: 'group' });
    await block(biscuit.id);
    const told = async () =>
      (await asBot('GET', '/api/channel-links/visit-messages?channel=telegram'))
        .json()
        .some((one: { address: string }) => one.address === '-7150');
    const attic = (await t.locations.create({ name: 'Attic', timeZone: null })).id;
    await t.channels.setSettings('telegram', '-7150', { locationId: attic });
    expect(await told()).toBe(false);
    await t.channels.setSettings('telegram', '-7150', { locationId });
    expect(await told()).toBe(true);
  });

  it('ends "I’m on my way" and takes the person off the shift', async () => {
    const ginger = await t.createUser('ginger', 'meow-meow', ['operator']);
    await t.schedules.setPersonSchedule(
      ginger.id,
      locationId,
      ([1, 2, 3, 4, 5, 6, 7] as const).map((day) => ({ day, from: '00:00', to: '23:59' })),
      t.clock.now(),
    );
    const session = await t.login('ginger', 'meow-meow');
    expect((await call(session, 'POST', '/api/visit/on-my-way')).statusCode).toBe(200);
    expect(t.farm.onMyWay(locationId)?.userId).toBe(ginger.id);
    const onShift = async () =>
      (await call(admin, 'GET', `/api/presence?locationId=${locationId}`))
        .json()
        .map((one: { userId: string }) => one.userId);
    expect(await onShift()).toContain(ginger.id);

    await block(ginger.id);
    expect(t.farm.onMyWay(locationId)).toBeNull();
    expect(await onShift()).not.toContain(ginger.id);
    const today = t.clock.now().toISOString().slice(0, 10);
    const calendar = await call(admin, 'GET', `/api/presence/calendar?from=${today}&to=${today}`);
    const week = await call(
      admin,
      'GET',
      `/api/schedules/week?locationId=${locationId}&from=${today}`,
    );
    for (const people of [calendar.json().locations[0].people, week.json().people]) {
      expect(people.map((one: { userId: string }) => one.userId)).not.toContain(ginger.id);
    }

    await unblock(ginger.id);
    expect(await onShift()).toContain(ginger.id);
  });

  it('tells what stops with a person: their tokens and the groups they linked', async () => {
    const patches = await t.createUser('patches', 'meow-meow', ['admin']);
    const session = await t.login('patches', 'meow-meow');
    await tokenOf(session, 'night bot', ['channels.link']);
    await link(session, '7201');
    await link(session, '-7202', { chatKind: 'group', title: 'Laser mouse room' });
    const access = await call(admin, 'GET', `/api/users/${patches.id}/access`);
    expect(access.statusCode).toBe(200);
    expect(access.json()).toEqual({
      tokens: ['night bot'],
      groupChats: [{ channel: 'telegram', title: 'Laser mouse room' }],
    });
    await t.accounts.setUserRoles(patches.id, []);
  });
});

describe('who can be blocked', () => {
  it('never yourself, also not through your token', async () => {
    const mine = await block(adminId);
    expect(mine.statusCode).toBe(400);
    expect(mine.json().code).toBe('cannot_block_self');
  });

  it('never the last admin who is not blocked', async () => {
    const keeper = await t.createUser('keeper', 'meow-meow', []);
    await t.accounts.createRole('door_cat', {
      labels: { en: 'Door cat' },
      permissions: ['users.manage'],
    });
    await t.accounts.setUserRoles(keeper.id, ['door_cat']);
    const session = await t.login('keeper', 'meow-meow');
    const second = await t.createUser('second', 'meow-meow', ['admin']);
    expect((await block(second.id)).statusCode).toBe(200);

    // Two admins, one of them blocked: the other one stays able to sign in.
    const refused = await block(adminId, session);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('last_admin');
    const stripped = await call(session, 'PATCH', `/api/users/${adminId}`, { roles: [] });
    expect(stripped.json().code).toBe('last_admin');
    const deleted = await call(session, 'DELETE', `/api/users/${adminId}`);
    expect(deleted.json().code).toBe('last_admin');
    // The blocked admin may go: nobody loses a way in.
    expect((await call(session, 'DELETE', `/api/users/${second.id}`)).statusCode).toBe(204);
  });

  it('nobody without users.manage, and no user the farm does not know', async () => {
    const viewer = await t.createUser('viewer', 'meow-meow', ['viewer']);
    const session = await t.login('viewer', 'meow-meow');
    expect((await block(adminId, session)).statusCode).toBe(403);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await block(unknown)).statusCode).toBe(404);
    expect((await unblock(unknown)).statusCode).toBe(404);
    expect((await call(admin, 'GET', `/api/users/${unknown}/access`)).statusCode).toBe(404);
    await t.accounts.deleteUser(viewer.id);
  });
});
