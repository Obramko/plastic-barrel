import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

afterAll(async () => {
  await t?.close();
});

function call(
  cookie: string,
  method: 'GET' | 'PATCH' | 'POST' | 'PUT',
  url: string,
  payload?: Record<string, unknown>,
) {
  const cookies = { pb_session: cookie };
  return payload === undefined
    ? t.app.inject({ method, url, cookies })
    : t.app.inject({ method, url, payload, cookies });
}

describe('renaming a user', () => {
  it('changes the name and keeps the person, their session and their roles', async () => {
    const mina = await t.createUser('mina', 'meow-meow', ['operator']);
    const session = await t.login('mina', 'meow-meow');
    const response = await call(admin, 'PATCH', `/api/users/${mina.id}`, { username: ' minerva ' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: mina.id,
      username: 'minerva',
      roles: ['operator'],
    });
    const me = await call(session, 'GET', '/api/auth/me');
    expect(me.json()).toMatchObject({ id: mina.id, username: 'minerva' });
    await expect(t.login('mina', 'meow-meow')).rejects.toThrow(/401|Invalid/);
    await expect(t.login('minerva', 'meow-meow')).resolves.toEqual(expect.any(String));
  });

  it('refuses a name another user has and changes nothing else in that request', async () => {
    const luna = await t.createUser('luna', 'meow-meow', ['viewer']);
    const response = await call(admin, 'PATCH', `/api/users/${luna.id}`, {
      username: 'whiskers',
      roles: ['operator'],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('name_taken');
    expect(await t.accounts.getUser(luna.id)).toMatchObject({
      username: 'luna',
      roles: ['viewer'],
    });
  });

  it('takes the name the user already has', async () => {
    const socks = await t.createUser('socks', 'meow-meow', []);
    const response = await call(admin, 'PATCH', `/api/users/${socks.id}`, { username: 'socks' });
    expect(response.statusCode).toBe(200);
  });

  it('refuses a name of spaces only', async () => {
    const tom = await t.createUser('tom', 'meow-meow', []);
    const response = await call(admin, 'PATCH', `/api/users/${tom.id}`, { username: '  ' });
    expect(response.statusCode).toBe(400);
    expect((await t.accounts.getUser(tom.id))?.username).toBe('tom');
  });

  it('shows the new name in the presence of a location at once', async () => {
    const ginger = await t.createUser('ginger', 'meow-meow', ['operator']);
    const locationId = t.farm.locations()[0]?.id as string;
    await t.schedules.addChange(
      { locationId, userId: ginger.id, kind: 'coming', from: t.clock.now(), to: hours(4) },
      { id: ginger.id, name: 'ginger' },
      t.clock.now(),
      'web',
    );
    await call(admin, 'PATCH', `/api/users/${ginger.id}`, { username: 'marmalade' });
    const presence = await call(admin, 'GET', `/api/presence?locationId=${locationId}`);
    expect(presence.json()).toEqual([
      expect.objectContaining({ userId: ginger.id, username: 'marmalade' }),
    ]);
  });

  it('hides the old name in the lines the log already has', async () => {
    const patches = await t.createUser('patches', 'meow-meow', []);
    await call(admin, 'PUT', '/api/system/logs', { categories: ['uploads'] });
    t.logBook.write('uploads', 'Upload by patches');
    await call(admin, 'PATCH', `/api/users/${patches.id}`, { username: 'calico' });
    const log = await call(admin, 'GET', '/api/system/logs/export');
    expect(log.body).not.toContain('patches');
    expect(log.body).toContain(`Upload by user ${patches.id.slice(0, 8)}`);
  });
});

function hours(count: number): Date {
  return new Date(t.clock.now().getTime() + count * 3_600_000);
}
