import { builtinRole } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../permissions.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;

beforeAll(async () => {
  t = await createTestApp({ kioskCounts: async () => new Map([['operator', 1]]) });
  await t.createUser('mina', 'mina-purrs', ['admin']);
  await t.createUser('socks', 'socks-purrs', ['operator']);
  await t.accounts.createRole('camera_watchers', {
    labels: { en: 'Camera watchers' },
    permissions: ['printers.view'],
  });
  await t.createUser('whiskers', 'whiskers-purrs', ['camera_watchers']);
  admin = await t.login('mina', 'mina-purrs');
});

afterAll(async () => {
  await t?.close();
});

function call(method: 'GET' | 'PUT' | 'DELETE' | 'POST', url: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

type RoleBody = {
  name: string;
  labels: Record<string, string>;
  permissions: string[];
  isAdmin: boolean;
  builtin: boolean;
  userCount: number;
  kioskCount: number;
};

async function list(): Promise<RoleBody[]> {
  return (await call('GET', '/api/roles')).json();
}

describe('roles API', () => {
  it('lists roles with labels, counts and the built-in flag', async () => {
    const roles = await list();
    const byName = new Map(roles.map((role) => [role.name, role]));
    expect(byName.get('operator')?.builtin).toBe(true);
    expect(byName.get('camera_watchers')).toMatchObject({
      builtin: false,
      labels: { en: 'Camera watchers' },
      isAdmin: false,
      userCount: 1,
      kioskCount: 0,
    });
    expect(byName.get('admin')?.permissions).toEqual([...PERMISSIONS]);
    expect(byName.get('admin')?.isAdmin).toBe(true);
    expect(byName.get('admin')?.userCount).toBe(1);
  });

  it('userCount leaves out kiosk accounts', async () => {
    // Socks holds operator; the injected kiosk count adds one kiosk account to the holders.
    const operator = (await list()).find((role) => role.name === 'operator');
    expect(operator?.kioskCount).toBe(1);
    expect(operator?.userCount).toBe(0);
  });

  it('creates a role with a label, rejects a bad name and no label', async () => {
    const created = await call('POST', '/api/roles', {
      name: 'cat_sitters',
      labels: { en: 'Cat sitters' },
      permissions: ['printers.view', 'printers.view'],
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: 'cat_sitters',
      labels: { en: 'Cat sitters' },
      permissions: ['printers.view'],
      builtin: false,
    });

    const noLabel = await call('POST', '/api/roles', { name: 'laser_mice', labels: {} });
    expect(noLabel.statusCode).toBe(400);
    expect(noLabel.json().code).toBe('invalid_role');

    const badName = await call('POST', '/api/roles', {
      name: 'Laser-mice',
      labels: { en: 'Laser mice' },
    });
    expect(badName.statusCode).toBe(400);
    expect(badName.json().code).toBe('invalid_role');
  });

  it('refuses a taken machine name and edits only a role that exists', async () => {
    const taken = await call('POST', '/api/roles', { name: 'viewer', labels: { en: 'Watchers' } });
    expect(taken.statusCode).toBe(400);
    expect(taken.json().code).toBe('name_taken');

    const missing = await call('PUT', '/api/roles/laser_mice', { labels: { en: 'Laser mice' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('role_not_found');
  });

  it('gives a role a declared permission, refuses one nobody declared', async () => {
    t.permissions.declare({ name: 'cameras.look', labels: { en: 'Look at cameras' }, hints: {} });
    const given = await call('PUT', '/api/roles/camera_watchers', {
      permissions: ['cameras.look', 'printers.view'],
    });
    expect(given.statusCode).toBe(200);
    expect(given.json().permissions).toEqual(['cameras.look', 'printers.view']);

    const unknown = await call('PUT', '/api/roles/camera_watchers', {
      permissions: ['cameras.lick'],
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_permissions');
  });

  it('rejects a ru label key, a 200-character label, and a whitespace-only first label', async () => {
    const ru = await call('POST', '/api/roles', {
      name: 'scratchers',
      labels: { en: 'Scratchers', ru: 'x' },
    });
    expect(ru.statusCode).toBe(400);
    expect(ru.json().code).toBe('invalid_request');

    const long = await call('POST', '/api/roles', {
      name: 'scratchers',
      labels: { en: 'x'.repeat(200) },
    });
    expect(long.statusCode).toBe(400);
    expect(long.json().code).toBe('invalid_request');

    const blank = await call('POST', '/api/roles', { name: 'scratchers', labels: { en: '   ' } });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().code).toBe('invalid_role');
    expect((await list()).some((role) => role.name === 'scratchers')).toBe(false);
  });

  it('PUT admin with permissions is refused, with labels works', async () => {
    const refused = await call('PUT', '/api/roles/admin', { permissions: ['printers.view'] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('admin_role_protected');

    const relabelled = await call('PUT', '/api/roles/admin', { labels: { en: 'Head cat' } });
    expect(relabelled.statusCode).toBe(200);
    expect(relabelled.json()).toMatchObject({
      name: 'admin',
      labels: { en: 'Head cat' },
      permissions: t.permissions
        .list()
        .map((p) => p.name)
        .sort(),
    });
  });

  it('deleting admin is refused', async () => {
    const response = await call('DELETE', '/api/roles/admin');
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('admin_role_protected');
    expect((await list()).some((role) => role.name === 'admin')).toBe(true);
  });

  it('restore on a custom role is 404 role_not_found, and on admin is 400', async () => {
    const custom = await call('POST', '/api/roles/camera_watchers/restore');
    expect(custom.statusCode).toBe(404);
    expect(custom.json().code).toBe('role_not_found');

    const adminRestore = await call('POST', '/api/roles/admin/restore');
    expect(adminRestore.statusCode).toBe(400);
    expect(adminRestore.json().code).toBe('admin_role_protected');
  });

  it('restore recreates viewer with defaults', async () => {
    await t.createUser('luna', 'luna-purrs', ['viewer']);
    expect((await call('DELETE', '/api/roles/viewer')).statusCode).toBe(204);
    expect((await list()).some((role) => role.name === 'viewer')).toBe(false);

    const restored = await call('POST', '/api/roles/viewer/restore');
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({
      name: 'viewer',
      builtin: true,
      labels: {},
      permissions: builtinRole('viewer')?.permissions,
    });
    expect((await list()).some((role) => role.name === 'viewer')).toBe(true);
  });

  it('deletes operator and a user left without roles still signs in and sees nothing', async () => {
    const socks = await t.login('socks', 'socks-purrs');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: socks },
      payload: { name: 'cat-cam', permissions: ['printers.view'] },
    });
    expect(created.statusCode).toBe(201);
    const token = created.json().token as string;
    const readWithToken = () =>
      t.app.inject({
        method: 'GET',
        url: '/api/printers',
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await readWithToken()).statusCode).toBe(200);

    expect((await call('DELETE', '/api/roles/operator')).statusCode).toBe(204);
    expect((await list()).some((role) => role.name === 'operator')).toBe(false);

    const again = await t.login('socks', 'socks-purrs');
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { pb_session: again },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ roles: [], permissions: [] });

    // The session opened before the deletion lost its access too.
    const printers = await t.app.inject({
      method: 'GET',
      url: '/api/printers',
      cookies: { pb_session: socks },
    });
    expect(printers.statusCode).toBe(403);

    // Her API token is narrowed to what she still holds, which is nothing.
    expect((await readWithToken()).statusCode).toBe(403);
  });

  it('GET /api/roles works with kiosks.manage alone, for the kiosk dialog', async () => {
    await t.accounts.createRole('screen_keepers', {
      labels: { en: 'Screen keepers' },
      permissions: ['kiosks.manage'],
    });
    await t.createUser('pumpkin', 'pumpkin-purrs', ['screen_keepers']);
    const pumpkin = await t.login('pumpkin', 'pumpkin-purrs');
    const allowed = await t.app.inject({
      method: 'GET',
      url: '/api/roles',
      cookies: { pb_session: pumpkin },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it('GET /api/roles works with users.manage alone and is 403 without either permission', async () => {
    await t.accounts.createRole('door_keepers', {
      labels: { en: 'Door keepers' },
      permissions: ['users.manage'],
    });
    await t.createUser('oreo', 'oreo-purrs', ['door_keepers']);
    const oreo = await t.login('oreo', 'oreo-purrs');
    const allowed = await t.app.inject({
      method: 'GET',
      url: '/api/roles',
      cookies: { pb_session: oreo },
    });
    expect(allowed.statusCode).toBe(200);

    const changing = await t.app.inject({
      method: 'PUT',
      url: '/api/roles/door_keepers',
      cookies: { pb_session: oreo },
      payload: { permissions: [] },
    });
    expect(changing.statusCode).toBe(403);

    const nobody = await t.login('whiskers', 'whiskers-purrs');
    const refused = await t.app.inject({
      method: 'GET',
      url: '/api/roles',
      cookies: { pb_session: nobody },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('missing_permission');
  });
});
