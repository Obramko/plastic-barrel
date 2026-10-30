import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskersId: string;
let patchesId: string;
let adminCookie: string;
let keeperCookie: string;

beforeAll(async () => {
  t = await createTestApp();
  whiskersId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  patchesId = (await t.createUser('patches', 'mrrp-mrrp', ['admin'])).id;
  await t.accounts.upsertRole('keeper', {
    labels: { en: 'Keeper' },
    permissions: ['users.manage'],
  });
  await t.createUser('tom', 'hiss-hiss', ['keeper']);
  adminCookie = await t.login('whiskers', 'purr-purr');
  keeperCookie = await t.login('tom', 'hiss-hiss');
});

afterAll(async () => {
  await t?.close();
});

function call(
  cookie: string,
  method: 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
) {
  const cookies = { pb_session: cookie };
  return payload === undefined
    ? t.app.inject({ method, url, cookies })
    : t.app.inject({ method, url, payload, cookies });
}

describe('admin lock-out protection', () => {
  it('keeps every permission on the admin role', async () => {
    const response = await call(adminCookie, 'PUT', '/api/roles/admin', {
      permissions: ['printers.view'],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('admin_role_protected');
    const roles = await t.accounts.listRoles();
    expect(roles.find((role) => role.name === 'admin')?.permissions).toContain('users.manage');
  });

  it('refuses to delete the admin role', async () => {
    const response = await call(adminCookie, 'DELETE', '/api/roles/admin');
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('admin_role_protected');
    expect((await t.accounts.listRoles()).some((role) => role.name === 'admin')).toBe(true);
  });

  it('lets an admin lose the role while another admin remains', async () => {
    const response = await call(adminCookie, 'PATCH', `/api/users/${patchesId}`, { roles: [] });
    expect(response.statusCode).toBe(200);
  });

  it('refuses to take the role from the last admin', async () => {
    const response = await call(keeperCookie, 'PATCH', `/api/users/${whiskersId}`, {
      roles: ['viewer'],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('last_admin');
    expect((await t.accounts.getUser(whiskersId))?.roles).toContain('admin');
  });

  it('refuses to delete the last admin', async () => {
    const response = await call(keeperCookie, 'DELETE', `/api/users/${whiskersId}`);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('last_admin');
    expect(await t.accounts.getUser(whiskersId)).not.toBeNull();
  });
});
