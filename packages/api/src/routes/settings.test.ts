import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;

const DEFAULTS = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  visitIdleAllowance: 0,
  telegramGroupS: 30,
  hostTemperatureLimitC: 80,
  mcuTemperatureLimitC: 80,
};

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const get = (session: string) =>
  t.app.inject({ method: 'GET', url: '/api/settings', cookies: { pb_session: session } });
const put = (session: string, layer: 'farm' | 'mine', payload: unknown) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/settings/${layer}`,
    cookies: { pb_session: session },
    payload: payload as object,
  });

describe('settings API', () => {
  it('answers the defaults on an empty database', async () => {
    const response = await get(viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ farm: DEFAULTS, mine: {}, effective: DEFAULTS });
  });

  it('lets settings.manage change farm values for everyone', async () => {
    const response = await put(admin, 'farm', { language: 'uk', visitToleranceMin: 30 });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toEqual({ ...DEFAULTS, language: 'uk', visitToleranceMin: 30 });
    expect((await get(viewer)).json().effective).toMatchObject({
      language: 'uk',
      visitToleranceMin: 30,
    });
  });

  it('refuses farm changes without settings.manage', async () => {
    expect((await put(viewer, 'farm', { language: 'en' })).statusCode).toBe(403);
  });

  it('overrides a value for one person and clears it with null', async () => {
    const set = await put(viewer, 'mine', { language: 'en', visitIntervalMin: 0 });
    expect(set.statusCode).toBe(200);
    expect(set.json().mine).toEqual({ language: 'en', visitIntervalMin: 0 });
    expect(set.json().effective).toMatchObject({ language: 'en', visitIntervalMin: 0 });
    expect((await get(admin)).json().effective.language).toBe('uk');

    const cleared = await put(viewer, 'mine', { language: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().mine).toEqual({ visitIntervalMin: 0 });
    expect(cleared.json().effective.language).toBe('uk');
  });

  it('refuses a farm-only setting as a personal override', async () => {
    const response = await put(viewer, 'mine', { telegramGroupS: 5 });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/telegramGroupS/);
  });

  it.each([
    ['an unknown setting', 'farm', { catnipLevel: 11 }],
    ['an unknown language', 'mine', { language: 'de' }],
    ['an unknown time zone', 'mine', { timeZone: 'Catland/Purrville' }],
    ['a UTC offset as the time zone', 'farm', { timeZone: '+05:30' }],
    ['a tolerance over 240 minutes', 'mine', { visitToleranceMin: 241 }],
    ['a negative interval', 'farm', { visitIntervalMin: -1 }],
    ['an idle allowance over 100', 'mine', { visitIdleAllowance: 101 }],
    ['a fractional grouping window', 'farm', { telegramGroupS: 2.5 }],
    ['null for a farm value', 'farm', { language: null }],
  ] as const)('refuses %s', async (_, layer, payload) => {
    const response = await put(admin, layer, payload);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    'language',
    'timeZone',
    'visitToleranceMin',
    'visitIntervalMin',
    'visitIdleAllowance',
    'telegramGroupS',
  ])('refuses null for the farm %s and keeps the stored value', async (key) => {
    const before = (await get(admin)).json().farm;
    const response = await put(admin, 'farm', { [key]: null });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(key);
    expect((await get(admin)).json().farm).toEqual(before);
  });

  it('accepts a known time zone', async () => {
    const response = await put(viewer, 'mine', { timeZone: 'Europe/Paris' });
    expect(response.json().effective.timeZone).toBe('Europe/Paris');
  });

  it('answers a token with its owner’s settings', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'scratching-post', permissions: ['printers.view'] },
    });
    await put(admin, 'mine', { visitToleranceMin: 5 });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(response.json().mine).toEqual({ visitToleranceMin: 5 });
  });

  it('refuses personal changes made with an API token', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'laser-mouse', permissions: ['printers.view'] },
    });
    const response = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      headers: { authorization: `Bearer ${created.json().token}` },
      payload: { visitToleranceMin: 90 },
    });
    expect(response.statusCode).toBe(403);
    expect((await get(admin)).json().mine).toEqual({ visitToleranceMin: 5 });
  });
});
