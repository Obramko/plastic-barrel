import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let viewer: string;
let extensionToken: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  viewer = await t.login('socks', 'meow-meow');
  const admin = await t.login('whiskers', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  extensionToken = token.json().token;
});

afterAll(async () => {
  await t?.close();
});

const asExtension = () => ({ authorization: `Bearer ${extensionToken}` });

describe('channel links', () => {
  let code: string;

  it('gives a signed-in user a one-time code', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram' },
    });
    expect(response.statusCode).toBe(201);
    code = response.json().code;
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
  });

  it('lets the extension redeem it once', async () => {
    const first = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1001', code: code.toLowerCase() },
    });
    expect(first.json()).toMatchObject({ username: 'socks' });
    const second = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1002', code },
    });
    expect(second.statusCode).toBe(400);
  });

  it('lists links with the users current permissions', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(response.json()).toEqual([
      expect.objectContaining({
        address: '1001',
        username: 'socks',
        permissions: ['notifications.view', 'printers.view'],
      }),
    ]);
  });

  it('does not let an ordinary user redeem codes', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram', address: '1003', code: 'AAAAAAAA' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('lets a user see and remove their own links', async () => {
    const mine = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/mine',
      cookies: { pb_session: viewer },
    });
    expect(mine.json()).toHaveLength(1);
    const removed = await t.app.inject({
      method: 'DELETE',
      url: '/api/channel-links/mine/telegram/1001',
      cookies: { pb_session: viewer },
    });
    expect(removed.statusCode).toBe(204);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(list.json()).toEqual([]);
  });

  it('remembers the chat language given at redeem time', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram' },
    });
    await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1003', code: created.json().code, locale: 'uk' },
    });
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(list.json()).toContainEqual(expect.objectContaining({ address: '1003', locale: 'uk' }));
  });

  it('does not hand out link codes to API tokens', async () => {
    // A link carries its user's full permissions, so a narrow token must not be able to create one.
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      headers: asExtension(),
      payload: { channel: 'telegram' },
    });
    expect(response.statusCode).toBe(403);
  });
});
