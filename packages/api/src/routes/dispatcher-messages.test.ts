import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;

async function token(permissions: string[]): Promise<string> {
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: `cat-${permissions.join('-')}`, permissions },
  });
  return made.json().token;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

afterAll(async () => {
  await t?.close();
});

describe('GET /api/channel-links/dispatcher-messages', () => {
  it('answers a channel extension, with nothing cleared nothing to tell', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/dispatcher-messages?channel=telegram',
      headers: { authorization: `Bearer ${await token(['channels.link'])}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
  });

  it('needs channels.link', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/dispatcher-messages?channel=telegram',
      headers: { authorization: `Bearer ${await token(['notifications.view'])}` },
    });
    expect(response.statusCode).toBe(403);
  });
});
