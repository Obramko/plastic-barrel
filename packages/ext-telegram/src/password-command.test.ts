import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

let t: TestApp;
/** One bot whose token may reset passwords, and one whose token may only link chats. */
let trusted: { telegram: FakeTelegram; bot: Bot };
let plain: { telegram: FakeTelegram; bot: Bot };

async function start(baseUrl: string, admin: string, permissions: string[]) {
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions },
  });
  const client = createPlasticBarrelClient(baseUrl, { token: token.json().token });
  const telegram = await FakeTelegram.start();
  const bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 0),
  });
  void bot.start();
  return { telegram, bot };
}

async function reply(
  telegram: FakeTelegram,
  chatId: number,
  said: string,
  chatType: 'private' | 'group' = 'private',
): Promise<string> {
  const before = telegram.sent.length;
  telegram.say(chatId, said, 'en', chatType);
  for (let i = 0; i < 300; i++) {
    const message = telegram.sent.slice(before).find((m) => m.chatId === chatId);
    if (message !== undefined) return message.text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No reply to "${said}"`);
}

beforeAll(async () => {
  t = await createTestApp({ publicUrl: 'https://farm.catfarm.example' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  const admin = await t.login('whiskers', 'purr-purr');
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  trusted = await start(baseUrl, admin, ['channels.link', 'passwords.reset']);
  plain = await start(baseUrl, admin, ['channels.link']);
  const socks = await t.login('socks', 'meow-meow');
  for (const [chat, kind] of [
    [601, 'private'],
    [-602, 'group'],
  ] as const) {
    const code = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: socks },
      payload: { channel: 'telegram' },
    });
    await reply(trusted.telegram, chat, `/link ${code.json().code}`, kind);
  }
});

afterAll(async () => {
  for (const each of [trusted, plain]) {
    await each?.bot.stop();
    await each?.telegram.stop();
  }
  await t?.close();
});

describe('/password', () => {
  it('sends the person of the chat a link that sets their password', async () => {
    const answer = await reply(trusted.telegram, 601, '/password');
    const token = /https:\/\/farm\.catfarm\.example\/reset-password#(\S+)/.exec(answer)?.[1];
    const done = await t.app.inject({
      method: 'POST',
      url: '/api/auth/password-reset',
      payload: { token, newPassword: 'soft-paws' },
    });
    expect(done.statusCode).toBe(204);
    await t.login('socks', 'soft-paws');
  });

  it('sends no link to a group or to a chat that is not linked', async () => {
    expect(await reply(trusted.telegram, -602, '/password', 'group')).toMatch(/personal/);
    const unknown = await reply(trusted.telegram, 603, '/password');
    expect(unknown).toMatch(/\/link/);
    expect(unknown).not.toMatch(/reset-password/);
  });

  it('points to an administrator when its token may not reset passwords', async () => {
    expect(await reply(plain.telegram, 601, '/password')).toMatch(/administrator/);
  });

  it('says to wait after three links in an hour', async () => {
    await reply(trusted.telegram, 601, '/password');
    await reply(trusted.telegram, 601, '/password');
    expect(await reply(trusted.telegram, 601, '/password')).toMatch(/in an hour/);
  });
});
