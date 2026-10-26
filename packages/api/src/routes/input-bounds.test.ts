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

const printer = { name: 'Mittens', baseUrl: 'http://127.0.0.1:9', apiKey: null };
const long = (length: number) => 'm'.repeat(length);

describe('input bounds', () => {
  it.each([
    [
      'a column past 19',
      {
        ...printer,
        placement: { placeId: '00000000-0000-4000-8000-000000000000', row: 0, column: 20 },
      },
    ],
    [
      'a negative row',
      {
        ...printer,
        placement: { placeId: '00000000-0000-4000-8000-000000000000', row: -1, column: 0 },
      },
    ],
    ['a name over 100 characters', { ...printer, name: long(101) }],
    ['more than 32 tags', { ...printer, tags: Array.from({ length: 33 }, (_, i) => `t${i}`) }],
    ['a tag over 40 characters', { ...printer, tags: [long(41)] }],
    ['an empty tag', { ...printer, tags: [''] }],
    ['a base URL over 2048 characters', { ...printer, baseUrl: `http://${long(2048)}` }],
    ['an API key over 256 characters', { ...printer, apiKey: long(257) }],
  ])('refuses a printer with %s', async (_, payload) => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload,
    });
    expect(response.statusCode).toBe(400);
  });

  it('refuses a login with a password over 1024 characters before hashing it', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'whiskers', password: long(1025) },
    });
    expect(response.statusCode).toBe(400);
  });

  it('refuses a username over 64 characters', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { pb_session: admin },
      payload: { username: long(65), password: 'purr-purr', roles: [] },
    });
    expect(response.statusCode).toBe(400);
  });

  it('refuses a token name over 100 characters', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: long(101), permissions: [] },
    });
    expect(response.statusCode).toBe(400);
  });

  it('refuses a link code over 64 characters', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'cat-bot', permissions: ['channels.link'] },
    });
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${created.json().token}` },
      payload: { channel: 'telegram', address: '42', code: long(65) },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).not.toMatch(/expired/);
  });
});
