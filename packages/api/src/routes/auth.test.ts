import { createFarmHooks } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
});

afterAll(async () => {
  await t?.close();
});

describe('authentication', () => {
  it('logs in with a cookie and answers me', async () => {
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'whiskers', password: 'purr-purr' },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((c) => c.name === 'pb_session');
    expect(cookie?.httpOnly).toBe(true);
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { pb_session: cookie?.value ?? '' },
    });
    expect(me.json()).toMatchObject({ username: 'whiskers', roles: ['admin'] });
    expect(me.json().permissions).toContain('users.manage');
  });

  it('gives the same answer for a wrong password and an unknown user', async () => {
    const wrong = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'whiskers', password: 'hiss' },
    });
    const unknown = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'nobody', password: 'hiss' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it('logs out', async () => {
    const cookie = await t.login('whiskers', 'purr-purr');
    await t.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { pb_session: cookie },
    });
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { pb_session: cookie },
    });
    expect(me.statusCode).toBe(401);
  });
});

describe('access control', () => {
  it('forbids a viewer from managing users', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { pb_session: cookie },
    });
    expect(response.statusCode).toBe(403);
  });

  it('lists users for an admin without password hashes', async () => {
    const cookie = await t.login('whiskers', 'purr-purr');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { pb_session: cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toMatch(/argon2|password/i);
  });

  it('refuses a route registered without a permission', async () => {
    const fresh = await buildApp({
      permissions: t.permissions,
      farm: t.farm,
      hooks: createFarmHooks(),
      accounts: t.accounts,
      channels: t.channels,
      printers: t.printers,
      places: t.places,
      uploads: t.uploads,
      plateFiles: t.plateFiles,
      printerFiles: t.printerFiles,
      distributions: t.distributions,
      runs: t.runs,
      slicerEndpoints: t.slicerEndpoints,
      locations: t.locations,
      powerSources: t.powerSources,
      customers: t.customers,
      parts: t.parts,
      products: t.products,
      plates: t.plates,
      bookStore: t.bookStore,
      orders: t.orders,
      queues: t.queues,
      stock: t.stock,
      externalServices: t.externalServices,
      colours: t.colours,
      lights: t.lights,
      lightSchedule: t.lightSchedule,
      printBlocks: t.printBlocks,
      schedules: t.schedules,
      models: t.models,
      files: t.files,
      secrets: t.secrets,
      notifications: t.notifications,
      printerLog: t.printerLog,
      bedMeasurements: t.bedMeasurements,
      configBackups: t.configBackups,
      settings: t.settings,
      clock: t.clock,
      cookieSecure: false,
    });
    expect(() => fresh.get('/api/forgotten', async () => 'oops')).toThrow(/permission/);
    await fresh.close();
  });
});

describe('API tokens', () => {
  it('shows the token once and authenticates with it', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'cat-bot', permissions: ['printers.view', 'printers.operate'] },
    });
    expect(created.statusCode).toBe(201);
    const token = created.json().token as string;
    expect(token).toMatch(/^pb_/);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
    });
    expect(list.body).not.toContain(token);
    expect(list.body).not.toMatch(/hash/i);
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.json().permissions).toEqual(['printers.operate', 'printers.view']);
  });

  it('refuses a token with more rights than its owner', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'greedy', permissions: ['users.manage'] },
    });
    expect(created.statusCode).toBe(400);
  });

  it('narrows a token when its owner loses permissions', async () => {
    const owner = await t.createUser('luna', 'moon-moon', ['operator']);
    const cookie = await t.login('luna', 'moon-moon');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'luna-bot', permissions: ['printers.operate'] },
    });
    await t.accounts.setUserRoles(owner.id, ['viewer']);
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(me.json().permissions).toEqual([]);
  });

  it('rejects an unknown token', async () => {
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer pb_nope' },
    });
    expect(me.statusCode).toBe(401);
  });
});
