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
  timeZone?: string;
  chatKind?: 'private' | 'group';
  roles?: string[];
}

/** A new viewer with a linked chat; returns the chat id, the user id and their session. */
async function linkedChat(
  options: ChatOptions = {},
): Promise<{ chatId: number; userId: string; cookie: string }> {
  const chatId = nextChat++;
  const username = `cat${chatId}`;
  const user = await t.createUser(username, 'meow-meow', options.roles ?? ['viewer']);
  const cookie = await t.login(username, 'meow-meow');
  const mine = {
    ...(options.language === undefined ? {} : { language: options.language }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  };
  if (Object.keys(mine).length > 0) {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: cookie },
      payload: mine,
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

function holdEvent(
  kind: 'clearing_hold_set' | 'clearing_hold_changed' | 'clearing_hold_ended',
  hold: { by: string | null; note: string; endsAt: string | null },
): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind,
    printerId: null,
    printerName: '',
    hold,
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

  it("the Telegram notifier sends to the recipients' private chats and to the group chats when asked", async () => {
    const named = await linkedChat();
    const other = await linkedChat();
    const group = await linkedChat({ chatKind: 'group' });
    const n = notifier();
    await n.push({ ...event('Mittens'), recipientIds: [named.userId], toGroupChats: true });
    await n.push({ ...event('Socks'), recipientIds: [named.userId], toGroupChats: false });
    await n.stop();
    expect(sentTo(named.chatId).map((m) => m.text)).toEqual([
      '2 notifications:\nMittens: print finished\nSocks: print finished',
    ]);
    expect(sentTo(other.chatId)).toEqual([]);
    expect(sentTo(group.chatId).map((m) => m.text)).toEqual(['Mittens: print finished']);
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

  describe('clearing holds', () => {
    const visitors = {
      by: 'whiskers',
      note: 'visitors on site',
      endsAt: '2026-10-26T17:00:00.000Z',
    };

    it('announces a hold at once, in each chat’s language and time zone', async () => {
      const { chatId, cookie } = await linkedChat({
        language: 'uk',
        timeZone: 'America/New_York',
        roles: ['operator'],
      });
      const group = nextChat++;
      await link(cookie, group, 'group');
      const n = notifier();
      await n.push(holdEvent('clearing_hold_set', visitors));
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual([
        'Заборона зняття до 13:00: visitors on site. Встановлено користувачем whiskers. ' +
          'Готові друки залишайте на столах.',
      ]);
      expect(sentTo(group).map((m) => m.text)).toEqual([
        'Clearing on hold until 17:00: visitors on site. Set by whiskers. ' +
          'Leave finished prints on the beds.',
      ]);
      await n.stop();
    });

    it('announces a change and both kinds of end', async () => {
      const { chatId } = await linkedChat({ roles: ['operator'] });
      const n = notifier();
      await n.push(
        holdEvent('clearing_hold_changed', {
          by: 'mittens',
          note: 'film crew',
          endsAt: '2026-10-27T09:00:00.000Z',
        }),
      );
      await n.push(holdEvent('clearing_hold_set', { ...visitors, endsAt: null }));
      await n.push(holdEvent('clearing_hold_ended', { ...visitors, by: 'mittens' }));
      await n.push(holdEvent('clearing_hold_ended', { ...visitors, by: null }));
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual([
        'Clearing hold changed: until 27 Oct, 09:00, film crew. Changed by mittens.',
        'Clearing on hold until further notice: visitors on site. Set by whiskers. ' +
          'Leave finished prints on the beds.',
        'Clearing hold ended by mittens. Plates can be cleared again.',
        'Clearing hold is over. Plates can be cleared again.',
      ]);
      await n.stop();
    });

    it('adds no second full stop after a note that ends with punctuation', async () => {
      const { chatId } = await linkedChat({ roles: ['operator'] });
      const n = notifier();
      await n.push(holdEvent('clearing_hold_set', { ...visitors, note: 'visitors on site.' }));
      await n.push(holdEvent('clearing_hold_changed', { ...visitors, note: 'film crew!' }));
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual([
        'Clearing on hold until 17:00: visitors on site. Set by whiskers. ' +
          'Leave finished prints on the beds.',
        'Clearing hold changed: until 17:00, film crew! Changed by whiskers.',
      ]);
      await n.stop();
    });

    it("the hold's announce reaches only the chosen chats", async () => {
      const named = await linkedChat({ roles: ['operator'] });
      const other = await linkedChat({ roles: ['operator'] });
      const group = await linkedChat({ chatKind: 'group', roles: ['operator'] });
      const n = notifier();
      await n.push({
        ...holdEvent('clearing_hold_set', visitors),
        recipientIds: [named.userId],
        toGroupChats: false,
      });
      await n.push({
        ...holdEvent('clearing_hold_changed', visitors),
        recipientIds: [],
        toGroupChats: true,
      });
      await settle();
      expect(sentTo(named.chatId).map((m) => m.text.split('.')[0])).toEqual([
        'Clearing on hold until 17:00: visitors on site',
      ]);
      expect(sentTo(other.chatId)).toEqual([]);
      expect(sentTo(group.chatId).map((m) => m.text.split(':')[0])).toEqual([
        'Clearing hold changed',
      ]);
      await n.stop();
    });

    it('reaches an operator without notifications.view, but not a person with neither', async () => {
      const operator = await linkedChat();
      const outsider = await linkedChat();
      await t.accounts.createRole('clearer', {
        labels: { en: 'Clearer' },
        permissions: ['printers.operate'],
      });
      await t.accounts.setUserRoles(operator.userId, ['clearer']);
      await t.accounts.setUserRoles(outsider.userId, []);
      const n = notifier();
      await n.push(holdEvent('clearing_hold_set', visitors));
      await settle();
      expect(sentTo(operator.chatId)).toHaveLength(1);
      expect(sentTo(outsider.chatId)).toEqual([]);
      await n.stop();
    });
  });
});
