import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccessTokenMinter } from '../channel-credentials.ts';
import { createTestApp, type TestApp } from '../test-app.ts';
import { testKeyFile } from '../test-service-account.ts';

let t: TestApp;
let admin: string;
let chatToken: Record<string, string>;
let linkToken: Record<string, string>;
let refuse = false;
const minted: string[] = [];

const mint: AccessTokenMinter = async (key) => {
  if (refuse) throw new Error(`Google said no to ${key.privateKey}`);
  minted.push(key.clientEmail);
  return {
    accessToken: `cat-access-token-${minted.length}`,
    expiresAt: new Date(t.clock.now().getTime() + 3_600_000),
  };
};

beforeAll(async () => {
  t = await createTestApp({ googleTokenMinter: mint });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  const token = async (permissions: string[]) =>
    `Bearer ${
      (
        await t.app.inject({
          method: 'POST',
          url: '/api/tokens',
          cookies: { pb_session: admin },
          payload: { name: permissions.join('+'), permissions },
        })
      ).json().token
    }`;
  chatToken = { authorization: await token(['channels.link', 'channels.credentials']) };
  linkToken = { authorization: await token(['channels.link']) };
});

afterAll(async () => {
  await t?.close();
});

const ask = (headers: Record<string, string>, channel = 'google-chat') =>
  t.app.inject({ method: 'POST', url: `/api/channel-credentials/${channel}`, headers });
const putKey = (value: string) =>
  t.app.inject({
    method: 'PUT',
    url: '/api/settings/google/service-account-key',
    cookies: { pb_session: admin },
    payload: { value },
  });

describe('short-lived channel credentials', () => {
  it('needs channels.credentials', async () => {
    expect((await ask(linkToken)).statusCode).toBe(403);
  });

  it('answers 409 not_configured while the farm has no key', async () => {
    const response = await ask(chatToken);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('not_configured');
  });

  it('hands out a token and its expiry, never the key, and reuses it', async () => {
    const key = testKeyFile();
    expect((await putKey(key.text)).statusCode).toBe(200);
    const first = await ask(chatToken);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({
      accessToken: 'cat-access-token-1',
      expiresAt: new Date(t.clock.now().getTime() + 3_600_000).toISOString(),
    });
    const again = await ask(chatToken);
    expect(again.json().accessToken).toBe('cat-access-token-1');
    expect(minted).toEqual(['cat-bot@catfarm.example']);
    expect(first.body + again.body).not.toContain('PRIVATE KEY');
  });

  it('answers 502 without details when the service refuses', async () => {
    t.clock.advance(3_600_000);
    refuse = true;
    try {
      const response = await ask(chatToken);
      expect(response.statusCode).toBe(502);
      expect(response.json().code).toBe('credentials_refused');
      expect(response.body).not.toContain('PRIVATE KEY');
      const book = t.logBook.export({ header: {}, people: 'shown', known: [] });
      expect(book).not.toContain('PRIVATE KEY');
    } finally {
      refuse = false;
    }
  });

  it('knows no other channel', async () => {
    const response = await ask(chatToken, 'telegram');
    expect(response.statusCode).toBe(404);
  });
});

describe('the service account key in the Google settings', () => {
  const read = async () =>
    (
      await t.app.inject({
        method: 'GET',
        url: '/api/settings/google',
        cookies: { pb_session: admin },
      })
    ).json();

  it('reports only the account’s email and when it was saved', async () => {
    const key = testKeyFile('laser-mouse@catfarm.example');
    const saved = await putKey(key.text);
    expect(saved.json()).toEqual({
      configured: true,
      clientEmail: 'laser-mouse@catfarm.example',
      updatedAt: t.clock.now().toISOString(),
    });
    expect((await read()).serviceAccountKey).toEqual(saved.json());
    expect(JSON.stringify(await read())).not.toContain('PRIVATE KEY');
    // The file is kept whole.
    expect(await t.secrets.get('google_service_account_key')).toBe(key.text);
  });

  it('refuses a file that is not a service account key, without quoting it', async () => {
    const file = JSON.parse(testKeyFile().text);
    for (const value of [
      'not json',
      JSON.stringify({ ...file, type: 'authorized_user' }),
      JSON.stringify({ ...file, client_email: undefined }),
      JSON.stringify({ ...file, private_key: undefined }),
    ]) {
      const response = await putKey(value);
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('PRIVATE KEY');
    }
    expect((await read()).serviceAccountKey.clientEmail).toBe('laser-mouse@catfarm.example');
  });

  it('removes the key, which turns the credentials off', async () => {
    const removed = await t.app.inject({
      method: 'DELETE',
      url: '/api/settings/google/service-account-key',
      cookies: { pb_session: admin },
    });
    expect(removed.json()).toEqual({ configured: false, clientEmail: null, updatedAt: null });
    expect((await ask(chatToken)).statusCode).toBe(409);
  });
});

describe('the bot’s last event', () => {
  it('is reported with the bot and read back with it', async () => {
    const at = '2026-10-26T05:00:00.000Z';
    const report = await t.app.inject({
      method: 'PUT',
      url: '/api/channel-links/google-chat/bot',
      headers: chatToken,
      payload: { username: 'cat-bot', lastEventAt: at },
    });
    expect(report.statusCode).toBe(200);
    const bot = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/google-chat/bot',
      cookies: { pb_session: admin },
    });
    expect(bot.json()).toMatchObject({ username: 'cat-bot', lastEventAt: at });
  });
});
