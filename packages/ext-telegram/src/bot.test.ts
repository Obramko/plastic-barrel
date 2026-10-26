import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let viewerCookie: string;

async function codeFor(cookie: string): Promise<string> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  return response.json().code;
}

async function reply(
  chatId: number,
  text: string,
  languageCode?: string,
  chatType: 'private' | 'group' = 'private',
): Promise<string> {
  const before = telegram.sent.length;
  telegram.say(chatId, text, languageCode, chatType);
  for (let i = 0; i < 300; i++) {
    const message = telegram.sent.slice(before).find((m) => m.chatId === chatId);
    if (message !== undefined) return message.text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No reply to "${text}"`);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  const admin = await t.login('whiskers', 'purr-purr');
  viewerCookie = await t.login('socks', 'meow-meow');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, { token: token.json().token });
  telegram = await FakeTelegram.start();
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 60_000),
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('bot commands', () => {
  it('explains itself to an unknown chat and says nothing about the farm', async () => {
    const text = await reply(501, '/status');
    expect(text).toMatch(/\/link/);
    expect(text).not.toMatch(/printing|idle/i);
  });

  it('links a chat with a code and records that it is private', async () => {
    const code = await codeFor(viewerCookie);
    expect(await reply(502, `/link ${code}`)).toMatch(/socks/);
    const links = await t.channels.listLinks('telegram');
    expect(links.find((link) => link.address === '502')?.chatKind).toBe('private');
  });

  it('records a group chat as a group when it links', async () => {
    const code = await codeFor(viewerCookie);
    expect(await reply(-507, `/link ${code}`, 'en', 'group')).toMatch(/socks/);
    const links = await t.channels.listLinks('telegram');
    expect(links.find((link) => link.address === '-507')?.chatKind).toBe('group');
  });

  it('rejects a wrong code', async () => {
    expect(await reply(503, '/link AAAAAAAA')).toMatch(/unknown|expired/i);
  });

  it('answers status for a linked chat', async () => {
    expect(await reply(502, '/status')).toMatch(/^Printers: /);
  });

  it('speaks Ukrainian to Ukrainian clients', async () => {
    expect(await reply(504, '/start', 'uk')).toMatch(/код/);
  });

  it("remembers the chat's language when it links", async () => {
    const code = await codeFor(viewerCookie);
    expect(await reply(505, `/link ${code}`, 'uk')).toMatch(/socks/);
    const links = await t.channels.listLinks('telegram');
    expect(links.find((link) => link.address === '505')?.locale).toBe('uk');
  });

  it('keeps printer states from a linked user who cannot see printers', async () => {
    // The extension token has printers.view; the answer must follow the linked user instead.
    await t.accounts.upsertRole('listener', ['notifications.view']);
    await t.createUser('ginger', 'mew-mew-mew', ['listener']);
    const code = await codeFor(await t.login('ginger', 'mew-mew-mew'));
    expect(await reply(506, `/link ${code}`)).toMatch(/ginger/);
    const answer = await reply(506, '/status');
    expect(answer).toMatch(/cannot see printers/);
    expect(answer).not.toMatch(/Printers:/);
  });

  it('answers a linked chat in the language of its link, not of the sender’s app', async () => {
    await t.createUser('pumpkin', 'purr-purr-purr', ['viewer']);
    const cookie = await t.login('pumpkin', 'purr-purr-purr');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: cookie },
      payload: { language: 'uk' },
    });
    const code = await codeFor(cookie);
    await reply(508, `/link ${code}`, 'en');
    expect(await reply(508, '/status', 'en')).toMatch(/^Принтери: /);
  });

  it('unlinks a chat', async () => {
    expect(await reply(502, '/unlink')).toMatch(/unlinked/i);
    expect(await reply(502, '/status')).toMatch(/\/link/);
  });
});
