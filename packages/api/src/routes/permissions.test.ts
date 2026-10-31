import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../permissions.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
});

afterAll(async () => {
  await t?.close();
});

describe('permissions routes', () => {
  it('GET /api/permissions is open to any signed-in user and 401 without a session', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const signedIn = await t.app.inject({
      method: 'GET',
      url: '/api/permissions',
      cookies: { pb_session: cookie },
    });
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json()).toEqual(PERMISSIONS.map((name) => ({ name, labels: {}, hints: {} })));

    const anonymous = await t.app.inject({ method: 'GET', url: '/api/permissions' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('GET /api/permissions lists lights.use, lights.control and lights.manage', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/permissions',
      cookies: { pb_session: cookie },
    });
    const names = (response.json() as { name: string }[]).map((item) => item.name);
    expect(names).toEqual(
      expect.arrayContaining(['lights.use', 'lights.control', 'lights.manage']),
    );
  });

  it('a declared permission reaches the admin role and nobody else', async () => {
    t.permissions.declare({
      name: 'cameras.watch',
      labels: { en: 'Watch cameras' },
      hints: { en: 'See the camera pictures' },
    });
    const me = async (username: string, password: string) => {
      const cookie = await t.login(username, password);
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/auth/me',
        cookies: { pb_session: cookie },
      });
      return response.json().permissions as string[];
    };
    expect(await me('whiskers', 'purr-purr')).toContain('cameras.watch');
    expect(await me('socks', 'meow-meow')).not.toContain('cameras.watch');
    const admin = (await t.accounts.listRoles()).find((role) => role.isAdmin);
    expect(admin?.permissions).toContain('cameras.watch');
  });
});
