import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmEvent } from './events-client.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { Notifier } from './notifier.ts';

let t: TestApp;
let telegram: FakeTelegram;
let client: ReturnType<typeof createPlasticBarrelClient>;
let api: Bot['api'];
let admin: string;
let nextChat = 700;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token: token.json().token });
  telegram = await FakeTelegram.start();
  api = new Bot('123:test', { client: { apiRoot: telegram.apiRoot } }).api;
});

afterAll(async () => {
  await telegram?.stop();
  await t?.close();
});

interface ChatOptions {
  /** The user's own language override; none by default, so the farm language applies. */
  language?: 'en' | 'uk';
  chatKind?: 'private' | 'group';
}

/** A new viewer with a linked chat; returns the chat id, the user id and their session. */
async function linkedChat(
  options: ChatOptions = {},
): Promise<{ chatId: number; userId: string; cookie: string }> {
  const chatId = nextChat++;
  const username = `cat${chatId}`;
  const user = await t.createUser(username, 'meow-meow', ['viewer']);
  const cookie = await t.login(username, 'meow-meow');
  if (options.language !== undefined) {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: cookie },
      payload: { language: options.language },
    });
  }
  await link(cookie, chatId, options.chatKind ?? 'private');
  return { chatId, userId: user.id, cookie };
}

async function link(cookie: string, chatId: number, chatKind: 'private' | 'group'): Promise<void> {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  // The chat reports English; the language comes from the settings instead.
  await client.POST('/api/channel-links/redeem', {
    body: {
      channel: 'telegram',
      address: String(chatId),
      code: code.json().code,
      locale: 'en',
      chatKind,
    },
  });
}

async function setFarm(settings: Record<string, unknown>): Promise<void> {
  const response = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: settings,
  });
  expect(response.statusCode).toBe(200);
}

function event(printerName: string, kind = 'print_finished'): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind,
    printerId: null,
    printerName,
    createdAt: '2026-10-26T04:00:00.000Z',
  };
}

/**
 * The farm's group window (30 s by default) is longer than any test, so tests decide when a group
 * goes out by calling `stop()`. Links are not cached, so every check sees the current permissions.
 */
function notifier(errors: unknown[] = []): Notifier {
  return new Notifier({
    links: new LinkCache(client, 0),
    send: (address, text) => api.sendMessage(address, text),
    onError: (error) => errors.push(error),
  });
}

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);

async function settle(ms = 200): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Notifier', () => {
  it('sends a single notification as one line when the farm’s group window ends', async () => {
    const { chatId } = await linkedChat();
    await setFarm({ telegramGroupS: 0 });
    try {
      const n = notifier();
      await n.push(event('Mittens'));
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual(['Mittens: print finished']);
    } finally {
      await setFarm({ telegramGroupS: 30 });
    }
  });

  it('collects notifications for the farm’s group window', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    await n.push(event('Mittens'));
    await settle();
    expect(sentTo(chatId)).toEqual([]);
    await n.stop();
    expect(sentTo(chatId)).toHaveLength(1);
  });

  it('groups notifications that arrive close together into one message', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    for (const name of ['Mittens', 'Socks', 'Tiger', 'Ginger', 'Patches']) {
      await n.push(event(name));
    }
    await n.stop();
    const sent = sentTo(chatId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text.split('\n')).toEqual([
      '5 notifications:',
      'Mittens: print finished',
      'Socks: print finished',
      'Tiger: print finished',
      'Ginger: print finished',
      'Patches: print finished',
    ]);
  });

  it('caps a large group at 20 lines', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    for (let i = 1; i <= 25; i++) await n.push(event(`Cat ${i}`, 'needs_check'));
    await n.stop();
    const lines = sentTo(chatId)[0]?.text.split('\n') ?? [];
    expect(lines[0]).toBe('25 notifications:');
    expect(lines).toHaveLength(22);
    expect(lines.at(-1)).toBe('…and 5 more');
  });

  it('writes to a private chat in its user’s language and to a group in the farm language', async () => {
    const { chatId, cookie } = await linkedChat({ language: 'uk' });
    const group = nextChat++;
    await link(cookie, group, 'group');
    const n = notifier();
    await n.push(event('Mittens', 'printer_offline'));
    await n.stop();
    expect(sentTo(chatId).map((m) => m.text)).toEqual(["Mittens: зник зі зв'язку"]);
    expect(sentTo(group).map((m) => m.text)).toEqual(['Mittens: went offline']);
  });

  it('follows a changed farm language in a group at once', async () => {
    const { chatId } = await linkedChat({ chatKind: 'group' });
    await setFarm({ language: 'uk' });
    try {
      const n = notifier();
      await n.push(event('Mittens'));
      await n.stop();
      expect(sentTo(chatId).map((m) => m.text)).toEqual(['Mittens: друк завершено']);
    } finally {
      await setFarm({ language: 'en' });
    }
  });

  it('sends nothing to a user without notifications.view', async () => {
    const { chatId, userId } = await linkedChat();
    const n = notifier();
    await t.accounts.setUserRoles(userId, []);
    await n.push(event('Mittens'));
    await n.stop();
    expect(sentTo(chatId)).toEqual([]);
  });

  it('drops a collected group when the user loses notifications.view before it goes out', async () => {
    const { chatId, userId } = await linkedChat();
    const n = notifier();
    await n.push(event('Mittens'));
    await t.accounts.setUserRoles(userId, []);
    await n.stop();
    expect(sentTo(chatId)).toEqual([]);
  });

  it('keeps delivering to other chats when one has blocked the bot', async () => {
    const blocked = await linkedChat();
    const open = await linkedChat();
    telegram.blocked.add(blocked.chatId);
    const errors: unknown[] = [];
    const n = notifier(errors);
    await n.push(event('Mittens'));
    await n.stop();
    expect(sentTo(open.chatId)).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('waits out a rate limit once and then sends', async () => {
    const { chatId } = await linkedChat();
    telegram.rateLimitOnce(chatId);
    const n = notifier();
    await n.push(event('Mittens'));
    await n.stop();
    expect(sentTo(chatId)).toHaveLength(1);
  });
});
