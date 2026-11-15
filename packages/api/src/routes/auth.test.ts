import { createFarmHooks } from '@plastic-barrel/core';
import {
  ChannelMessageRepository,
  PrinterHistoryRepository,
  PrinterStatsRepository,
  SystemStateRepository,
} from '@plastic-barrel/db';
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
      kiosks: t.kiosks,
      channels: t.channels,
      quietHours: t.quietHours,
      printers: t.printers,
      places: t.places,
      uploads: t.uploads,
      plateFiles: t.plateFiles,
      versionSettings: t.versionSettings,
      versionProjects: t.versionProjects,
      slicerLinks: t.slicerLinks,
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
      densityCorrections: t.densityCorrections,
      spoolHistory: t.spoolHistory,
      farmActions: t.farmActions,
      filamentCurves: t.filamentCurves,
      lights: t.lights,
      lightSchedule: t.lightSchedule,
      printBlocks: t.printBlocks,
      reservations: t.reservations,
      shiftEndQuestions: t.shiftEndQuestions,
      decisionLog: t.decisionLog,
      channelRecord: new ChannelMessageRepository(t.database.db),
      schedules: t.schedules,
      models: t.models,
      files: t.files,
      uploadSessionsDir: `${t.disk.tempDir}/sessions`,
      backups: {} as never,
      secrets: t.secrets,
      notifications: t.notifications,
      printerLog: t.printerLog,
      heaterActions: t.heaterActions,
      bedMeasurements: t.bedMeasurements,
      printerStats: new PrinterStatsRepository(t.database.db),
      printerHistory: new PrinterHistoryRepository(t.database.db),
      configBackups: t.configBackups,
      settings: t.settings,
      system: new SystemStateRepository(t.database.db),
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

describe('changing your own password', () => {
  async function change(
    cookie: string,
    body: { currentPassword: string; newPassword: string; endOtherSessions: boolean },
  ) {
    return t.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      cookies: { pb_session: cookie },
      payload: body,
    });
  }

  async function signedIn(cookie: string): Promise<boolean> {
    const me = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { pb_session: cookie },
    });
    return me.statusCode === 200;
  }

  async function tokenFor(cookie: string): Promise<string> {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'cat-bot', permissions: ['printers.view'] },
    });
    return created.json().token as string;
  }

  it('changes the password with the right current one', async () => {
    await t.createUser('pumpkin', 'pumpkin-pie', ['viewer']);
    const phone = await t.login('pumpkin', 'pumpkin-pie');

    const response = await change(phone, {
      currentPassword: 'pumpkin-pie',
      newPassword: 'pumpkin-tart',
      endOtherSessions: false,
    });

    expect(response.statusCode).toBe(204);
    const old = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'pumpkin', password: 'pumpkin-pie' },
    });
    expect(old.statusCode).toBe(401);
    expect(await t.login('pumpkin', 'pumpkin-tart')).not.toBe('');
  });

  it('refuses a wrong current password and keeps the old one', async () => {
    await t.createUser('pepper', 'pepper-mill', ['viewer']);
    const phone = await t.login('pepper', 'pepper-mill');

    const response = await change(phone, {
      currentPassword: 'pepper-pot',
      newPassword: 'pepper-corn',
      endOtherSessions: true,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('wrong_current_password');
    expect(await t.login('pepper', 'pepper-mill')).not.toBe('');
    expect(await signedIn(phone)).toBe(true);
  });

  it('refuses an API token', async () => {
    await t.createUser('ginger', 'ginger-snap', ['operator']);
    const token = await tokenFor(await t.login('ginger', 'ginger-snap'));

    const response = await t.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        currentPassword: 'ginger-snap',
        newPassword: 'ginger-bread',
        endOtherSessions: true,
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('session_required');
    expect(await t.login('ginger', 'ginger-snap')).not.toBe('');
  });

  it('refuses a new password shorter than 8 characters', async () => {
    await t.createUser('nutmeg', 'nutmeg-seed', ['viewer']);
    const phone = await t.login('nutmeg', 'nutmeg-seed');

    const response = await change(phone, {
      currentPassword: 'nutmeg-seed',
      newPassword: 'mew',
      endOtherSessions: false,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('signs out the other sessions on request, keeping this one and the tokens', async () => {
    await t.createUser('biscuit', 'biscuit-tin', ['operator']);
    await t.createUser('cookie', 'cookie-jar', ['viewer']);
    const laptop = await t.login('biscuit', 'biscuit-tin');
    const phone = await t.login('biscuit', 'biscuit-tin');
    const someoneElse = await t.login('cookie', 'cookie-jar');
    const token = await tokenFor(laptop);

    const response = await change(phone, {
      currentPassword: 'biscuit-tin',
      newPassword: 'biscuit-box',
      endOtherSessions: true,
    });

    expect(response.statusCode).toBe(204);
    expect(await signedIn(phone)).toBe(true);
    expect(await signedIn(laptop)).toBe(false);
    expect(await signedIn(someoneElse)).toBe(true);
    const viaToken = await t.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(viaToken.statusCode).toBe(200);
  });

  it('keeps the other sessions when asked to', async () => {
    await t.createUser('mochi', 'mochi-ball', ['viewer']);
    const laptop = await t.login('mochi', 'mochi-ball');
    const phone = await t.login('mochi', 'mochi-ball');

    const response = await change(phone, {
      currentPassword: 'mochi-ball',
      newPassword: 'mochi-roll',
      endOtherSessions: false,
    });

    expect(response.statusCode).toBe(204);
    expect(await signedIn(phone)).toBe(true);
    expect(await signedIn(laptop)).toBe(true);
  });
});
