import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, registerErrorHandler } from './errors.ts';
import { createTestApp, type TestApp } from './test-app.ts';

const NOBODY = '00000000-0000-4000-8000-0000000000ff';
/** Stands for the signed-in admin's id in a URL; the id exists only once the test app runs. */
const ADMIN_ID = '{admin}';

let t: TestApp;
let admin: string;
let adminId: string;
let viewer: string;
let token: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('mittens', 'mittens-pass', ['admin'])).id;
  await t.createUser('socks', 'socks-pass', ['viewer']);
  admin = await t.login('mittens', 'mittens-pass');
  viewer = await t.login('socks', 'socks-pass');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'cat flap',
      permissions: ['notifications.view', 'channels.link'],
    },
  });
  token = created.json().token;
});

afterAll(async () => {
  await t?.close();
});

type Call = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  as?: 'admin' | 'viewer' | 'token' | 'nobody';
  payload?: unknown;
};

async function codeOf(call: Call): Promise<{ status: number; code: unknown; error: unknown }> {
  const as = call.as ?? 'admin';
  const response = await t.app.inject({
    method: call.method,
    url: call.url,
    ...(as === 'admin' ? { cookies: { pb_session: admin } } : {}),
    ...(as === 'viewer' ? { cookies: { pb_session: viewer } } : {}),
    ...(as === 'token' ? { headers: { authorization: `Bearer ${token}` } } : {}),
    ...(call.payload === undefined ? {} : { payload: call.payload as object }),
  });
  const body = response.json();
  return { status: response.statusCode, code: body.code, error: body.error };
}

describe('error codes', () => {
  it.each<[string, Call, number, string]>([
    [
      'no credentials',
      { method: 'GET', url: '/api/printers', as: 'nobody' },
      401,
      'authentication_required',
    ],
    [
      'a missing permission',
      { method: 'GET', url: '/api/users', as: 'viewer' },
      403,
      'missing_permission',
    ],
    [
      'a malformed body',
      { method: 'POST', url: '/api/places', payload: {} },
      400,
      'invalid_request',
    ],
    [
      'an unknown setting',
      { method: 'PUT', url: '/api/settings/farm', payload: { catnip: 3 } },
      400,
      'unknown_setting',
    ],
    [
      'a farm-only setting as an override',
      { method: 'PUT', url: '/api/settings/mine', payload: { onMyWayTimeoutMin: 10 } },
      400,
      'farm_only_setting',
    ],
    [
      'a farm value for a setting each person holds alone',
      { method: 'PUT', url: '/api/settings/farm', payload: { displaySortPhone: 'name:asc' } },
      400,
      'personal_setting',
    ],
    [
      'an invalid setting value',
      { method: 'PUT', url: '/api/settings/farm', payload: { timeZone: 'Catland/Purrville' } },
      400,
      'invalid_setting',
    ],
    [
      'an inverted clearing time range',
      { method: 'PUT', url: '/api/settings/farm', payload: { clearMinS: 120, clearMaxS: 60 } },
      400,
      'clearing_range_inverted',
    ],
    [
      'an inverted spool change time range',
      {
        method: 'PUT',
        url: '/api/settings/farm',
        payload: { spoolChangeMinS: 400, spoolChangeMaxS: 300 },
      },
      400,
      'spool_change_range_inverted',
    ],
    [
      'personal settings from a token',
      { method: 'PUT', url: '/api/settings/mine', as: 'token', payload: {} },
      403,
      'session_required',
    ],
    [
      'an unknown printer',
      { method: 'GET', url: `/api/printers/${NOBODY}` },
      404,
      'printer_not_found',
    ],
    [
      'unknown printers to clear',
      {
        method: 'POST',
        url: '/api/printers/plate-cleared',
        payload: { printers: [{ id: NOBODY }] },
      },
      404,
      'printer_not_found',
    ],
    [
      'an unknown place',
      { method: 'PATCH', url: `/api/places/${NOBODY}`, payload: { name: 'Cat tower' } },
      404,
      'place_not_found',
    ],
    [
      'a placement in an unknown place',
      {
        method: 'POST',
        url: '/api/printers',
        payload: {
          name: 'Luna',
          baseUrl: 'http://luna.local',
          apiKey: null,
          placement: { placeId: NOBODY, row: 0, column: 0 },
        },
      },
      400,
      'unknown_place',
    ],
    [
      'a taken username',
      {
        method: 'POST',
        url: '/api/users',
        payload: { username: 'socks', password: 'long-enough', roles: [] },
      },
      400,
      'name_taken',
    ],
    [
      'unknown roles',
      {
        method: 'POST',
        url: '/api/users',
        payload: { username: 'tiger', password: 'long-enough', roles: ['catnip-dealer'] },
      },
      400,
      'unknown_roles',
    ],
    [
      'an unknown user',
      { method: 'PATCH', url: `/api/users/${NOBODY}`, payload: {} },
      404,
      'user_not_found',
    ],
    [
      'deleting yourself',
      { method: 'DELETE', url: '/api/users/{admin}' },
      400,
      'cannot_delete_self',
    ],
    [
      'taking admin from the last admin',
      { method: 'PATCH', url: '/api/users/{admin}', payload: { roles: [] } },
      400,
      'last_admin',
    ],
    [
      'editing the permissions of the admin role',
      { method: 'PUT', url: '/api/roles/admin', payload: { permissions: [] } },
      400,
      'admin_role_protected',
    ],
    [
      'deleting the admin role',
      { method: 'DELETE', url: '/api/roles/admin' },
      400,
      'admin_role_protected',
    ],
    [
      'a new role without a label',
      { method: 'POST', url: '/api/roles', payload: { name: 'camera_watchers', labels: {} } },
      400,
      'invalid_role',
    ],
    [
      'a permission nobody declared',
      { method: 'PUT', url: '/api/roles/viewer', payload: { permissions: ['cats.pet'] } },
      400,
      'unknown_permissions',
    ],
    [
      'restoring a role that is not built in',
      { method: 'POST', url: '/api/roles/camera_watchers/restore' },
      404,
      'role_not_found',
    ],
    [
      'a bad link code',
      {
        method: 'POST',
        url: '/api/channel-links/redeem',
        as: 'token',
        payload: { channel: 'telegram', address: '42', code: 'MEOWMEOW' },
      },
      400,
      'invalid_link_code',
    ],
    [
      'link codes from a token',
      {
        method: 'POST',
        url: '/api/channel-links/codes',
        as: 'token',
        payload: { channel: 'telegram' },
      },
      403,
      'session_required',
    ],
    [
      'marking read from a token',
      { method: 'POST', url: '/api/notifications/read', as: 'token', payload: { ids: [] } },
      403,
      'session_required',
    ],
    [
      'an unknown API route',
      { method: 'GET', url: '/api/cat-toys', as: 'nobody' },
      404,
      'not_found',
    ],
    [
      'an unknown method on a known path',
      { method: 'DELETE', url: '/api/health', as: 'nobody' },
      404,
      'not_found',
    ],
    [
      'wrong credentials',
      {
        method: 'POST',
        url: '/api/auth/login',
        as: 'nobody',
        payload: { username: 'mittens', password: 'wrong-pass' },
      },
      401,
      'invalid_credentials',
    ],
    [
      'a wrong current password',
      {
        method: 'POST',
        url: '/api/auth/password',
        payload: {
          currentPassword: 'wrong-pass',
          newPassword: 'new-pass-1',
          endOtherSessions: false,
        },
      },
      400,
      'wrong_current_password',
    ],
    [
      'a password change from a token',
      {
        method: 'POST',
        url: '/api/auth/password',
        as: 'token',
        payload: {
          currentPassword: 'mittens-pass',
          newPassword: 'new-pass-1',
          endOtherSessions: false,
        },
      },
      403,
      'session_required',
    ],
  ])('answers %s with its code', async (_name, call, status, code) => {
    const answer = await codeOf({ ...call, url: call.url.replace(ADMIN_ID, adminId) });
    expect(answer.status).toBe(status);
    expect(answer.code).toBe(code);
    expect(typeof answer.error).toBe('string');
  });

  it('refuses a token with permissions its owner lacks, with a code', async () => {
    await t.accounts.createRole('kitten', {
      labels: { en: 'Kitten' },
      permissions: ['tokens.own'],
    });
    await t.createUser('tiger', 'tiger-pass', ['kitten']);
    const tiger = await t.login('tiger', 'tiger-pass');
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: tiger },
      payload: { name: 'cat flap', permissions: ['printers.view'] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('permissions_not_held');
  });

  it('lists every code it uses in the OpenAPI document', async () => {
    const document = (await t.app.inject({ method: 'GET', url: '/api/openapi.json' })).json();
    const schemas = JSON.stringify(document);
    for (const code of ERROR_CODES) expect(schemas, code).toContain(`"${code}"`);
  });
});

describe('unexpected errors', () => {
  /** An app with the error handler and routes that fail like a database or a plugin does. */
  async function failingApp() {
    const logged: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        logged.push(String(chunk));
        done();
      },
    });
    const app = Fastify({ logger: { level: 'error', stream } });
    registerErrorHandler(app);
    app.get('/database', async () => {
      throw Object.assign(new Error('duplicate key value violates "cats_name_key"'), {
        code: '23505',
      });
    });
    app.get('/plugin', async () => {
      throw Object.assign(new Error('Catnip refused'), { statusCode: 409, code: 'CATNIP_REFUSED' });
    });
    app.get('/gateway', async () => {
      throw Object.assign(new Error('Litter box upstream is down'), {
        statusCode: 502,
        code: 'FST_LITTER',
      });
    });
    await app.ready();
    return { app, logged };
  }

  it('answer a server failure without its details and log the original', async () => {
    const { app, logged } = await failingApp();
    for (const [url, status, original] of [
      ['/database', 500, 'cats_name_key'],
      ['/gateway', 502, 'Litter box upstream is down'],
    ] as const) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(status);
      expect(response.json(), url).toEqual({ error: 'Internal server error' });
      expect(logged.join(''), url).toContain(original);
    }
    await app.close();
  });

  it('keep the status and text of a refusal but never a code from outside the list', async () => {
    const { app } = await failingApp();
    const response = await app.inject({ method: 'GET', url: '/plugin' });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'Catnip refused' });
    await app.close();
  });
});
