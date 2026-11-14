import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
const DAY = 24 * 3600 * 1000;
const UNKNOWN = '00000000-0000-4000-8000-0000000000ff';

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const call = (
  cookie: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) =>
  t.app.inject({ method, url, cookies: { pb_session: cookie }, ...(payload ? { payload } : {}) });

/** Signs a screen in as the kiosk, as a pairing would; answers the screen's cookie. */
async function connect(kioskId: string, name: string | null = null) {
  const session = newToken();
  await t.kiosks.createScreenSession(
    { kioskId, tokenHash: session.hash, name, connectedBy: 'whiskers' },
    (n) => `Screen ${n}`,
    t.clock.now(),
    new Date(t.clock.now().getTime() + 14 * DAY),
  );
  return session.value;
}

describe('managing kiosks', () => {
  it('makes a kiosk with the kiosk role by default and lists it', async () => {
    const made = await call(admin, 'POST', '/api/kiosks', { name: 'Farm screen', kind: 'touch' });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({
      name: 'Farm screen',
      kind: 'touch',
      roles: ['kiosk'],
      shows: null,
      screens: [],
    });
    const list = await call(admin, 'GET', '/api/kiosks');
    expect(list.json().map((k: { name: string }) => k.name)).toContain('Farm screen');
  });

  it('a new display board shows small cards', async () => {
    const made = await call(admin, 'POST', '/api/kiosks', { name: 'Office board', kind: 'board' });
    const settings = await call(admin, 'GET', `/api/kiosks/${made.json().id}/settings`);
    expect(settings.json().own).toEqual({ kioskDisplayStyle: 'small' });
    expect(settings.json().effective.kioskDisplayStyle).toBe('small');
  });

  it('refuses a taken name, an unknown role and any admin role', async () => {
    const refused = async (payload: object) => {
      const response = await call(admin, 'POST', '/api/kiosks', payload);
      expect(response.statusCode).toBe(400);
      return response.json().code;
    };
    expect(await refused({ name: 'Farm screen', kind: 'touch' })).toBe('kiosk_name_taken');
    expect(await refused({ name: 'Cat tower', kind: 'touch', roles: ['purr_patrol'] })).toBe(
      'unknown_roles',
    );
    expect(await refused({ name: 'Mittens screen', kind: 'touch', roles: ['admin'] })).toBe(
      'admin_role_protected',
    );
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('top_cat', '{}', '{}', true)`.execute(t.database.db);
    expect(await refused({ name: 'Mittens screen', kind: 'touch', roles: ['top_cat'] })).toBe(
      'admin_role_protected',
    );
    const names = (await call(admin, 'GET', '/api/kiosks'))
      .json()
      .map((k: { name: string }) => k.name);
    expect(names).not.toContain('Mittens screen');
  });

  it('changes a kiosk, but never to an admin role', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Rack screen', kind: 'touch' })
    ).json();
    const place = await t.places.create({ name: 'Window sill', kind: 'rack', rows: 1, columns: 2 });
    const changed = await call(admin, 'PATCH', `/api/kiosks/${made.id}`, {
      name: 'Rack board',
      kind: 'board',
      roles: ['kiosk', 'viewer'],
      shows: { locations: [], places: [place.id], printers: [] },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({
      name: 'Rack board',
      kind: 'board',
      roles: ['kiosk', 'viewer'],
      shows: { locations: [], places: [place.id], printers: [] },
    });
    const refused = await call(admin, 'PATCH', `/api/kiosks/${made.id}`, {
      roles: ['kiosk', 'admin'],
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('admin_role_protected');
    expect(
      (await call(admin, 'GET', '/api/kiosks')).json().find((k: { id: string }) => k.id === made.id)
        .roles,
    ).toEqual(['kiosk', 'viewer']);
    const missing = await call(admin, 'PATCH', `/api/kiosks/${UNKNOWN}`, { name: 'Nobody' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('kiosk_not_found');
  });

  it('needs kiosks.manage', async () => {
    expect((await call(operator, 'GET', '/api/kiosks')).statusCode).toBe(403);
    expect(
      (await call(operator, 'POST', '/api/kiosks', { name: 'Sneaky', kind: 'touch' })).statusCode,
    ).toBe(403);
    expect(
      (await call(operator, 'PUT', '/api/kiosks/settings', { kioskSize: '150' })).statusCode,
    ).toBe(403);
  });

  it('keeps a kiosk’s own settings and refuses a person’s setting on it', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Big screen', kind: 'touch' })
    ).json();
    const set = await call(admin, 'PUT', `/api/kiosks/${made.id}/settings`, {
      kioskSize: '150',
      language: 'uk',
      animations: 'off',
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().own).toEqual({ kioskSize: '150', language: 'uk', animations: 'off' });
    expect(set.json().effective).toMatchObject({ kioskSize: '150', language: 'uk' });
    const cleared = await call(admin, 'PUT', `/api/kiosks/${made.id}/settings`, {
      animations: null,
    });
    expect(cleared.json().own).toEqual({ kioskSize: '150', language: 'uk' });
    for (const payload of [{ visitToleranceMin: 10 }, { onMyWayTimeoutMin: 5 }]) {
      const refused = await call(admin, 'PUT', `/api/kiosks/${made.id}/settings`, payload);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('invalid_setting');
    }
  });

  it('changes the farm’s kiosk values with kiosks.manage alone', async () => {
    await t.accounts.createRole('screen_keepers', {
      labels: { en: 'Screen keepers' },
      permissions: ['kiosks.manage'],
    });
    await t.createUser('pumpkin', 'squeak-squeak', ['screen_keepers']);
    const keeper = await t.login('pumpkin', 'squeak-squeak');
    const set = await call(keeper, 'PUT', '/api/kiosks/settings', { kioskScreenSaverMin: 10 });
    expect(set.statusCode).toBe(200);
    expect(set.json().kioskScreenSaverMin).toBe(10);
    const refused = await call(keeper, 'PUT', '/api/kiosks/settings', { language: 'uk' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('invalid_setting');
  });

  it('renames and disconnects a screen, which signs it out at once', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Bowl screen', kind: 'touch' })
    ).json();
    const cookie = await connect(made.id);
    expect((await call(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    const screen = (await call(admin, 'GET', '/api/kiosks'))
      .json()
      .find((k: { id: string }) => k.id === made.id).screens[0];
    expect(screen).toMatchObject({ name: 'Screen 1', connectedBy: 'whiskers' });
    const renamed = await call(admin, 'PATCH', `/api/kiosks/${made.id}/screens/${screen.id}`, {
      name: 'By the food bowl',
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().screens[0].name).toBe('By the food bowl');
    const gone = await call(admin, 'DELETE', `/api/kiosks/${made.id}/screens/${screen.id}`);
    expect(gone.statusCode).toBe(204);
    expect((await call(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    const again = await call(admin, 'DELETE', `/api/kiosks/${made.id}/screens/${screen.id}`);
    expect(again.statusCode).toBe(404);
  });

  it('deleting a kiosk signs all its screens out', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Short-lived', kind: 'touch' })
    ).json();
    const first = await connect(made.id);
    const second = await connect(made.id);
    expect((await call(admin, 'DELETE', `/api/kiosks/${made.id}`)).statusCode).toBe(204);
    expect((await call(first, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await call(second, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await call(admin, 'DELETE', `/api/kiosks/${made.id}`)).statusCode).toBe(404);
  });
});

describe('kiosks and the people on the Access page', () => {
  it('the user list leaves kiosks out, and says how many there are', async () => {
    const users = (await call(admin, 'GET', '/api/users')).json();
    expect(users.map((u: { username: string }) => u.username).sort()).toEqual([
      'pumpkin',
      'socks',
      'whiskers',
    ]);
    const kiosks = (await call(admin, 'GET', '/api/kiosks')).json();
    const count = await call(admin, 'GET', '/api/kiosks/count');
    expect(count.json()).toEqual({ count: kiosks.length });
  });

  it('a kiosk cannot be changed or deleted as a user, so it never gets a password', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Locked screen', kind: 'touch' })
    ).json();
    const password = await call(admin, 'PATCH', `/api/users/${made.id}`, {
      password: 'catnip-catnip',
    });
    expect(password.statusCode).toBe(404);
    const roles = await call(admin, 'PATCH', `/api/users/${made.id}`, { roles: ['admin'] });
    expect(roles.statusCode).toBe(404);
    expect((await call(admin, 'DELETE', `/api/users/${made.id}`)).statusCode).toBe(404);
    expect(
      (await call(admin, 'GET', '/api/kiosks'))
        .json()
        .some((k: { id: string }) => k.id === made.id),
    ).toBe(true);
  });

  it('a kiosk session that is not a screen gets nothing', async () => {
    const made = (
      await call(admin, 'POST', '/api/kiosks', { name: 'Backdoor screen', kind: 'touch' })
    ).json();
    const session = newToken();
    await t.accounts.createSession(made.id, session.hash, new Date(t.clock.now().getTime() + DAY));
    expect((await call(session.value, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });
});
