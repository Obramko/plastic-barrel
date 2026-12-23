import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { Apologies, type FarmEvent, locationNameOf, Notifier } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { retryAfterS } from './clear-buttons.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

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
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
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

// Each test links chats of its own. A notification goes to every linked chat, so the chats of the
// tests before would make each test slower than the last; they are unlinked first.
beforeEach(async () => {
  for (const link of await t.channels.listLinks('telegram')) {
    await t.channels.deleteLink('telegram', link.address);
  }
});

interface ChatOptions {
  /** The user's own language override; none by default, so the farm language applies. */
  language?: 'en' | 'uk';
  /** The user's own grouping window and choice for sent messages; the farm's by default. */
  notificationGroupS?: number;
  closedMessages?: 'leave' | 'mark' | 'remove';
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
    ...(options.notificationGroupS === undefined
      ? {}
      : { notificationGroupS: options.notificationGroupS }),
    ...(options.closedMessages === undefined ? {} : { closedMessages: options.closedMessages }),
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
function notifier(errors: unknown[] = [], delayMs = 0): Notifier {
  const later = async <T>(call: () => Promise<T>): Promise<T> => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return call();
  };
  return new Notifier({
    links: new LinkCache(client, 0),
    locationName: locationNameOf(client),
    send: (address, text) => later(() => api.sendMessage(address, text)),
    edit: (address, messageId, text) => later(() => api.editMessageText(address, messageId, text)),
    remove: (address, messageId) => later(() => api.deleteMessage(address, messageId)),
    retryAfterS,
    onError: (error) => errors.push(error),
  });
}

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);

async function settle(ms = 200): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  for (let waited = 0; !check(); waited += 20) {
    if (waited > timeoutMs) throw new Error('condition never became true');
    await settle(20);
  }
}

describe('Notifier', () => {
  it('sends a single notification as one line when the farm’s group window ends', async () => {
    const { chatId } = await linkedChat();
    await setFarm({ notificationGroupS: 0 });
    try {
      const n = notifier();
      await n.push(event('Mittens'));
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual(['Mittens: print finished']);
    } finally {
      await setFarm({ notificationGroupS: 30 });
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
    expect(sentTo(chatId).map((m) => m.text)).toEqual(['Mittens: зник зі зв’язку']);
    expect(sentTo(group).map((m) => m.text)).toEqual(['Mittens: went offline']);
  });

  it('sends a notification kept out of private chats to the group only', async () => {
    const { chatId, cookie } = await linkedChat();
    const group = nextChat++;
    await link(cookie, group, 'group');
    const n = notifier();
    await n.push({ ...event('Mittens'), toPrivateChats: false });
    await n.stop();
    expect(sentTo(chatId)).toEqual([]);
    expect(sentTo(group).map((m) => m.text)).toEqual(['Mittens: print finished']);
  });

  it('leaves out a chat the channel says it handles in its own way', async () => {
    const { chatId, cookie } = await linkedChat({ roles: ['operator'] });
    const group = nextChat++;
    await link(cookie, group, 'group');
    const n = new Notifier({
      links: new LinkCache(client, 0),
      send: (address, text) => api.sendMessage(address, text),
      edit: (address, messageId, text) => api.editMessageText(address, messageId, text),
      skips: (link) => link.chatKind === 'group',
    });
    await n.push(event('Mittens'));
    await n.push(
      holdEvent('clearing_hold_set', {
        by: 'whiskers',
        note: 'visitors on site',
        endsAt: '2026-10-26T17:00:00.000Z',
      }),
    );
    await n.stop();
    expect(sentTo(chatId)).toHaveLength(2);
    expect(sentTo(group)).toEqual([]);
  });

  it('sends a printer notification to the private chats of the people on shift only', async () => {
    const tiger = await linkedChat();
    const nala = await linkedChat();
    const group = nextChat++;
    await link(nala.cookie, group, 'group');
    const n = notifier();
    await n.push({ ...event('Mittens'), privateChatIds: [tiger.userId] });
    await n.stop();
    expect(sentTo(tiger.chatId).map((m) => m.text)).toEqual(['Mittens: print finished']);
    expect(sentTo(nala.chatId)).toEqual([]);
    expect(sentTo(group).map((m) => m.text)).toEqual(['Mittens: print finished']);
  });

  it('keeps a group that follows a location to it, but for danger nobody else would hear of', async () => {
    const { chatId, cookie } = await linkedChat();
    const [cattery, workshop] = [nextChat++, nextChat++];
    const locations: string[] = [];
    for (const [group, name] of [
      [cattery, 'Cattery'],
      [workshop, 'Workshop'],
    ] as const) {
      const created = await t.app.inject({
        method: 'POST',
        url: '/api/locations',
        cookies: { pb_session: admin },
        payload: { name },
      });
      locations.push(created.json().id);
      await link(cookie, group, 'group');
      const saved = await t.app.inject({
        method: 'PUT',
        url: `/api/channel-links/telegram/${group}/settings`,
        cookies: { pb_session: admin },
        payload: { locationId: created.json().id, dayThread: 'off' },
      });
      expect(saved.statusCode).toBe(200);
    }
    const [atCattery, atWorkshop] = locations as [string, string];
    const n = notifier();
    await n.push({ ...event('Mittens', 'print_paused'), shelf: 'now', locationIds: [atCattery] });
    await n.push({ ...event('Luna'), locationIds: [atWorkshop] });
    await n.stop();
    expect(sentTo(cattery).map((m) => m.text)).toEqual(['Mittens: print paused']);
    expect(sentTo(workshop).map((m) => m.text)).toEqual(['Luna: print finished']);
    // Private chats follow shifts, not the location of a group.
    expect(sentTo(chatId)).toHaveLength(2);

    const danger = {
      ...event('Luna', 'printer_warning'),
      reason: 'driver_overheated',
      shelf: 'now',
      locationIds: [atWorkshop],
    };
    const one = notifier();
    await one.push(danger);
    await one.stop();
    expect(sentTo(cattery)).toHaveLength(1);
    expect(sentTo(workshop)).toHaveLength(2);
    await t.channels.deleteLink('telegram', String(workshop));
    const alone = notifier();
    await alone.push({ ...danger, id: crypto.randomUUID() });
    await alone.stop();
    expect(sentTo(cattery)).toHaveLength(2);
    // The group of another location hears where it is; the private chat knows its printers.
    expect(sentTo(cattery).at(-1)?.text).toMatch(/^Workshop: Luna: /);
    expect(sentTo(workshop).at(-1)?.text).toMatch(/^Luna: /);
    expect(sentTo(chatId).at(-1)?.text).toMatch(/^Luna: /);

    // Danger at both locations in one message: each line of another location names it, also after
    // an edit and after a restart.
    const both = notifier();
    const far = { ...danger, id: crypto.randomUUID() };
    const near = { ...danger, id: crypto.randomUUID(), printerName: 'Mittens' };
    await both.push(far);
    await settle();
    await both.push({ ...near, locationIds: [atCattery] });
    await settle();
    await both.close(near.id, 'cooled');
    await both.stop();
    const message = sentTo(cattery).at(-1);
    const edits = () => telegram.edits.filter((edit) => edit.messageId === message?.messageId);
    expect(edits().at(-1)?.text).toMatch(/\nWorkshop: Luna: .*\nMittens: .* ✓/);
    const again = notifier();
    const restored = {
      address: String(cattery),
      ref: String(message?.messageId),
      shelf: 'now',
      notificationIds: [far.id],
    };
    await again.restore([restored], [far]);
    await again.close(far.id, 'cooled');
    await again.stop();
    expect(edits().at(-1)?.text).toMatch(/^Workshop: Luna: .* ✓/);
  });

  it('sends to private chats when an older server leaves the flag out', async () => {
    const { chatId, cookie } = await linkedChat();
    const group = nextChat++;
    await link(cookie, group, 'group');
    const n = notifier();
    await n.push(event('Mittens'));
    await n.stop();
    expect(sentTo(chatId).map((m) => m.text)).toEqual(['Mittens: print finished']);
    expect(sentTo(group).map((m) => m.text)).toEqual(['Mittens: print finished']);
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

    it('announces a switch of the scheduler at once, naming who did it (scheduler switch spec 7.4)', async () => {
      const { chatId } = await linkedChat({ language: 'uk', roles: ['operator'] });
      const group = nextChat++;
      const { cookie } = await linkedChat({ roles: ['operator'] });
      await link(cookie, group, 'group');
      const n = notifier();
      await n.push({
        id: crypto.randomUUID(),
        kind: 'scheduler_mode_changed',
        printerId: null,
        printerName: '',
        reason: 'on',
        hold: { by: 'tiger', note: '', endsAt: null },
        createdAt: '2026-10-26T04:00:00.000Z',
      });
      await settle();
      expect(sentTo(chatId).map((m) => m.text)).toEqual([
        'Автозапуск увімкнено (tiger): принтери в авто самі беруть плити зі своїх черг.',
      ]);
      expect(sentTo(group).map((m) => m.text)).toEqual([
        'tiger turned auto starts on: printers in auto take plates from their queues by themselves.',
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

// The grouping windows here are real seconds, so the tests run longer than the default allows.
describe('closed notifications', { timeout: 15_000 }, () => {
  const editsOf = (chatId: number) => telegram.edits.filter((m) => m.chatId === chatId);

  it('drops a line still waiting in the window when its notification closes', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    await n.push(event('Socks'));
    await n.close(whiskers.id, 'plate_cleared');
    await n.stop();
    expect(sentTo(chatId).map((m) => m.text)).toEqual(['Socks: print finished']);
  });

  it('sends nothing when every waiting line closed', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    await n.close(whiskers.id, 'plate_cleared');
    await n.stop();
    expect(sentTo(chatId)).toEqual([]);
  });

  it('collects each chat for its own window: a private chat for its user’s, a group for the farm’s', async () => {
    await setFarm({ notificationGroupS: 1 });
    try {
      const snowball = await linkedChat({ notificationGroupS: 600 });
      const group = await linkedChat({ chatKind: 'group' });
      const n = notifier();
      await n.push(event('Mittens'));
      // Tiger finishes after the group's one-second window has gone out, long inside Snowball's.
      await until(() => sentTo(group.chatId).length === 1);
      await n.push(event('Tiger'));
      expect(sentTo(snowball.chatId)).toEqual([]);
      await n.stop();
      expect(sentTo(snowball.chatId).map((m) => m.text)).toEqual([
        '2 notifications:\nMittens: print finished\nTiger: print finished',
      ]);
      expect(sentTo(group.chatId).map((m) => m.text)).toEqual([
        'Mittens: print finished',
        'Tiger: print finished',
      ]);
    } finally {
      await setFarm({ notificationGroupS: 30 });
    }
  });

  it('leaves a sent message alone by default', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    await n.stop();
    await n.close(whiskers.id, 'plate_cleared');
    expect(sentTo(chatId)).toHaveLength(1);
    expect(editsOf(chatId)).toEqual([]);
  });

  it('marks the closed line of a sent message when the chat asks for it', async () => {
    const en = await linkedChat({ closedMessages: 'mark' });
    const uk = await linkedChat({ closedMessages: 'mark', language: 'uk' });
    const n = notifier();
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    await n.push(event('Socks'));
    await n.stop();
    await n.close(whiskers.id, 'plate_cleared');
    await n.close(whiskers.id, 'plate_cleared');
    expect(editsOf(en.chatId).map((m) => [m.messageId, m.text, m.buttons])).toEqual([
      [
        sentTo(en.chatId)[0]?.messageId,
        '2 notifications:\nWhiskers: print finished ✓ plate cleared\nSocks: print finished',
        [],
      ],
    ]);
    expect(editsOf(uk.chatId).map((m) => m.text)).toEqual([
      'Сповіщень: 2\nWhiskers: друк завершено ✓ друк знято\nSocks: друк завершено',
    ]);
  });

  it('marks a hold announcement once the hold ends', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'mark' });
    const n = notifier();
    const set = holdEvent('clearing_hold_set', { by: 'whiskers', note: 'visitors', endsAt: null });
    await n.push(set);
    await settle();
    await n.close(set.id, 'hold_ended');
    expect(editsOf(chatId).map((m) => m.text)).toEqual([`${sentTo(chatId)[0]?.text} ✓ hold ended`]);
    await n.stop();
  });

  it('marks lines that close together in one message, ending with every mark', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'mark' });
    const errors: unknown[] = [];
    const n = notifier(errors, 100);
    const whiskers = event('Whiskers');
    const socks = event('Socks');
    await n.push(whiskers);
    await n.push(socks);
    await n.stop();
    await Promise.all([n.close(whiskers.id, 'plate_cleared'), n.close(socks.id, 'plate_cleared')]);
    const edits = editsOf(chatId);
    expect(edits.length).toBeLessThanOrEqual(2);
    expect(edits.at(-1)?.text).toBe(
      '2 notifications:\nWhiskers: print finished ✓ plate cleared\nSocks: print finished ✓ plate cleared',
    );
    // No edit may fail.
    expect(
      errors.filter((error) => (error as { method?: string }).method === 'editMessageText'),
    ).toEqual([]);
  });

  it('drops a notification that closed while it was being queued', async () => {
    const { chatId } = await linkedChat();
    const n = notifier();
    const whiskers = event('Whiskers');
    const pushing = n.push(whiskers);
    await n.close(whiskers.id, 'plate_cleared');
    await pushing;
    await n.stop();
    expect(sentTo(chatId)).toEqual([]);
  });

  it('marks a message whose notification closed while it was being sent', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'mark' });
    const n = notifier([], 200);
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    const stopping = n.stop();
    await settle(50);
    await n.close(whiskers.id, 'plate_cleared');
    await stopping;
    await until(() => editsOf(chatId).length === 1);
    expect(editsOf(chatId).map((m) => m.text)).toEqual([
      'Whiskers: print finished ✓ plate cleared',
    ]);
  });
});

describe('a chat that removes messages already sent (sent message rules, 12.4af)', () => {
  const editsOf = (chatId: number) => telegram.edits.filter((m) => m.chatId === chatId);
  const deletedIn = (chatId: number) => telegram.deleted.filter((m) => m.chatId === chatId);

  it('takes a closed line out, then deletes the message once every line closed', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'remove' });
    const n = notifier();
    const whiskers = event('Whiskers');
    const socks = event('Socks');
    await n.push(whiskers);
    await n.push(socks);
    await n.stop();
    await n.close(whiskers.id, 'plate_cleared');
    expect(editsOf(chatId).map((m) => m.text)).toEqual(['Socks: print finished']);
    expect(deletedIn(chatId)).toEqual([]);
    await n.close(socks.id, 'plate_cleared');
    expect(deletedIn(chatId)).toEqual([{ chatId, messageId: sentTo(chatId)[0]?.messageId }]);
    expect(editsOf(chatId)).toHaveLength(1);
  });

  it('marks the closed lines instead in a channel that cannot delete', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'remove' });
    const n = new Notifier({
      links: new LinkCache(client, 0),
      send: (address, text) => api.sendMessage(address, text),
      edit: (address, messageId, text) => api.editMessageText(address, messageId, text),
    });
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    await n.stop();
    await n.close(whiskers.id, 'plate_cleared');
    expect(editsOf(chatId).map((m) => m.text)).toEqual([
      'Whiskers: print finished ✓ plate cleared',
    ]);
    expect(deletedIn(chatId)).toEqual([]);
  });

  it('deletes a Now message once its print resumed', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'remove' });
    const n = notifier();
    const paused = { ...event('Tiger', 'print_paused'), reason: 'runout', shelf: 'now' };
    await n.push(paused);
    await until(() => sentTo(chatId).length === 1);
    await n.close(paused.id, 'resumed', '2026-10-26T21:07:00.000Z');
    await until(() => deletedIn(chatId).length === 1);
    expect(deletedIn(chatId)).toEqual([{ chatId, messageId: sentTo(chatId)[0]?.messageId }]);
    expect(editsOf(chatId)).toEqual([]);
    await n.stop();
  });

  it('deletes a message whose notification closed while it was being sent', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'remove' });
    const n = notifier([], 200);
    const whiskers = event('Whiskers');
    await n.push(whiskers);
    const stopping = n.stop();
    await settle(50);
    await n.close(whiskers.id, 'plate_cleared');
    await stopping;
    await until(() => deletedIn(chatId).length === 1);
    expect(editsOf(chatId)).toEqual([]);
  });

  it('deletes the picture that followed a message with the message', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'remove' });
    const n = new Notifier({
      links: new LinkCache(client, 0),
      send: (address, text) => api.sendMessage(address, text),
      edit: (address, messageId, text) => api.editMessageText(address, messageId, text),
      remove: (address, messageId) => api.deleteMessage(address, messageId),
      picture: (address) => api.sendMessage(address, 'the bed'),
    });
    const held = { ...event('Tiger', 'needs_check'), reason: 'bed_not_empty', shelf: 'now' };
    await n.push(held);
    await until(() => sentTo(chatId).length === 2);
    await n.stop();
    await n.close(held.id, 'check_cleared');
    await until(() => deletedIn(chatId).length === 2);
    expect(deletedIn(chatId)).toEqual(
      sentTo(chatId).map(({ messageId }) => ({ chatId, messageId })),
    );
  });

  it('sends a warning that came back as a new message once the old one was deleted', async () => {
    await setFarm({ closedMessages: 'remove' });
    try {
      const { chatId } = await linkedChat({ chatKind: 'group' });
      const n = notifier();
      const warning = () => ({
        ...event('Tiger', 'printer_warning'),
        printerId: 'tiger',
        reason: 'stepper_hot',
        shelf: 'now',
      });
      const first = warning();
      await n.push(first);
      await until(() => sentTo(chatId).length === 1);
      await n.close(first.id, 'warning_cleared');
      await until(() => deletedIn(chatId).length === 1);
      await n.push(warning());
      await until(() => sentTo(chatId).length === 2);
      expect(editsOf(chatId)).toEqual([]);
      await n.stop();
    } finally {
      await setFarm({ closedMessages: 'leave' });
    }
  });
});

describe('a chat with notifications switched off', () => {
  it('gets no notification and no hold announcement, while the others still do', async () => {
    const quiet = await linkedChat();
    const loud = await linkedChat();
    await t.channels.setNotify('telegram', String(quiet.chatId), false);
    const n = notifier();
    await n.push(event('Mittens'));
    await n.push(holdEvent('clearing_hold_set', { by: 'whiskers', note: '', endsAt: null }));
    await n.stop();
    expect(sentTo(quiet.chatId)).toEqual([]);
    expect(sentTo(loud.chatId)).toHaveLength(2);
  });
});

describe('shelves (notifications design section 4)', { timeout: 15_000 }, () => {
  const editsOf = (chatId: number) => telegram.edits.filter((m) => m.chatId === chatId);
  /** A notifier that passes whether a message rings or stays silent, as the real outbox does. */
  function shelfNotifier(apologies?: Apologies): Notifier {
    return new Notifier({
      ...(apologies === undefined ? {} : { apologies }),
      links: new LinkCache(client, 0),
      send: (address, text, _rows, ring, silent) =>
        api.sendMessage(address, text, {
          ...(ring === true ? { disable_notification: false } : {}),
          ...(silent === true ? { disable_notification: true } : {}),
        }),
      edit: (address, messageId, text) => api.editMessageText(address, messageId, text),
      retryAfterS,
    });
  }
  const now = (name: string, kind: string, reason: string | null = null): FarmEvent => ({
    ...event(name, kind),
    printerId: crypto.randomUUID(),
    reason,
    shelf: 'now',
  });

  it('the first Now message after a farewell says sorry, the next one does not', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const apologies = new Apologies({ now: () => new Date('2026-10-26T20:40:00.000Z') });
    apologies.owe(String(chatId), new Date('2026-10-26T22:20:00.000Z'));
    const n = shelfNotifier(apologies);
    await n.push(now('Tiger', 'print_paused', 'runout'));
    await until(() => sentTo(chatId).length === 1);
    await n.push(now('Luna', 'print_paused', 'jam'));
    await until(() => sentTo(chatId).length === 2);
    expect(sentTo(chatId).map((message) => message.text)).toEqual([
      'Sorry, something came up after all. Have a look if you still can.\nTiger: print paused, out of filament',
      'Luna: print paused, filament stuck',
    ]);
    await n.stop();
  });

  it('a pause goes out at once though the group window is ten minutes', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    await n.push(now('Tiger', 'print_paused', 'runout'));
    await until(() => sentTo(chatId).length === 1);
    expect(sentTo(chatId)[0]).toMatchObject({
      text: 'Tiger: print paused, out of filament',
      silent: false,
    });
    await n.stop();
  });

  it('two runouts within a minute are one message', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    await n.push(now('Tiger', 'print_paused', 'runout'));
    await until(() => sentTo(chatId).length === 1);
    await n.push(now('Luna', 'print_paused', 'runout'));
    await until(() => editsOf(chatId).length === 1);
    expect(sentTo(chatId)).toHaveLength(1);
    expect(editsOf(chatId)[0]?.text.split('\n')).toEqual([
      '2 notifications:',
      'Tiger: print paused, out of filament',
      'Luna: print paused, out of filament',
    ]);
    await n.stop();
  });

  it('a runout and a jam within a minute are two', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    await n.push(now('Tiger', 'print_paused', 'runout'));
    await n.push(now('Luna', 'print_paused', 'jam'));
    await until(() => sentTo(chatId).length === 2);
    expect(editsOf(chatId)).toEqual([]);
    await n.stop();
  });

  it('a failed print and its check are one message', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    const words = "Lost communication with MCU 'mcu'";
    const check = { ...now('Tiger', 'needs_check', 'emergency_stop'), detail: words };
    await n.push(check);
    await until(() => sentTo(chatId).length === 1);
    await n.push({
      ...now('Tiger', 'print_failed'),
      printerId: check.printerId,
      detail: words,
    });
    await until(() => editsOf(chatId).length === 1);
    expect(sentTo(chatId)).toHaveLength(1);
    expect(sentTo(chatId)[0]?.text).toBe(
      "Tiger: needs a check, Klipper stopped: Lost communication with MCU 'mcu'",
    );
    expect(editsOf(chatId)[0]?.text.split('\n')).toEqual([
      '2 notifications:',
      "Tiger: needs a check, Klipper stopped: Lost communication with MCU 'mcu'",
      "Tiger: print failed, Klipper stopped: Lost communication with MCU 'mcu'",
    ]);
    await n.stop();
  });

  it('a dispatcher message goes at once and is silent', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    await n.push({ ...event('Tiger', 'printer_offline'), shelf: 'dispatcher' });
    await until(() => sentTo(chatId).length === 1);
    expect(sentTo(chatId)[0]).toMatchObject({ text: 'Tiger: went offline', silent: true });
    await n.stop();
  });

  it('a failed start goes to the dispatcher with a sound', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    await n.push({ ...event('Tiger', 'print_start_failed'), shelf: 'dispatcher' });
    await until(() => sentTo(chatId).length === 1);
    expect(sentTo(chatId)[0]?.silent).toBe(false);
    await n.stop();
  });

  it('a log notification is never sent', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 0 });
    const n = shelfNotifier();
    await n.push({ ...event('Tiger', 'needs_check'), reason: 'restart', shelf: 'log' });
    await n.stop();
    await settle();
    expect(sentTo(chatId)).toEqual([]);
  });

  it('a light stuck on for three minutes is never sent', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 0 });
    const n = shelfNotifier();
    const stuck = {
      ...event('Tiger', 'printer_warning'),
      reason: 'light_stuck_on',
      shelf: 'dispatcher',
      deliverAt: new Date(Date.now() + 400).toISOString(),
    };
    await n.push(stuck);
    await settle(100);
    await n.close(stuck.id, 'warning_cleared');
    await settle(600);
    expect(sentTo(chatId)).toEqual([]);
    await n.stop();
  });

  it('a slow warning that lasts goes out when it is due', async () => {
    const { chatId } = await linkedChat({ notificationGroupS: 0 });
    const n = shelfNotifier();
    await n.push({
      ...event('Tiger', 'printer_warning'),
      reason: 'bed_out_of_level',
      shelf: 'dispatcher',
      deliverAt: new Date(Date.now() + 300).toISOString(),
    });
    await settle(100);
    expect(sentTo(chatId)).toEqual([]);
    await until(() => sentTo(chatId).length === 1);
    await n.stop();
  });

  it('a repeat sends the message again to the people on site', async () => {
    const ann = await linkedChat({ notificationGroupS: 600 });
    const bob = await linkedChat({ notificationGroupS: 600 });
    const n = shelfNotifier();
    const paused = now('Tiger', 'print_paused', 'runout');
    await n.push(paused);
    await until(() => sentTo(ann.chatId).length === 1 && sentTo(bob.chatId).length === 1);
    await n.repeat(paused, [ann.userId]);
    await until(() => sentTo(ann.chatId).length === 2);
    expect(sentTo(ann.chatId)[1]).toMatchObject({
      text: 'Tiger: print paused, out of filament',
      silent: false,
    });
    expect(sentTo(bob.chatId)).toHaveLength(1);
    await n.stop();
  });

  it('a resumed pause edits the message though closedMessages is leave', async () => {
    const { chatId } = await linkedChat({ closedMessages: 'leave', timeZone: 'UTC' });
    const n = shelfNotifier();
    const paused = now('Tiger', 'print_paused', 'runout');
    await n.push(paused);
    await until(() => sentTo(chatId).length === 1);
    await n.close(paused.id, 'resumed', '2026-10-26T21:07:00.000Z');
    // A closing that comes while the message is on its way out is written once the message is sent.
    await until(() => editsOf(chatId).length > 0);
    expect(editsOf(chatId).map((m) => m.text)).toEqual([
      'Tiger: print paused, out of filament ✓ print resumed at 21:07',
    ]);
    await n.stop();
  });

  it('a digest after quiet hours leaves out the log', async () => {
    const { chatId } = await linkedChat();
    const n = shelfNotifier();
    const sent = await n.digest(String(chatId), [
      { ...event('Tiger', 'needs_check'), reason: 'restart', shelf: 'log' },
      now('Luna', 'print_paused', 'runout'),
    ]);
    expect(sent).toBe(true);
    expect(sentTo(chatId).map((m) => m.text)).toEqual(['Luna: print paused, out of filament']);
  });
});

describe('Notifier routing by shelf (release spec 5.2 to 5.4)', () => {
  function routed(sent: Array<{ address: string; text: string; silent: boolean }>): Notifier {
    return new Notifier({
      links: new LinkCache(client, 0),
      send: async (address, text, _rows, _ring, silent) => {
        sent.push({ address, text, silent: silent === true });
        return { message_id: sent.length };
      },
      edit: async () => undefined,
    });
  }
  const onShelf = (name: string, kind: string, shelf: string): FarmEvent => ({
    ...event(name, kind),
    shelf,
  });

  it('sends "print finished" only to a person whose Visit row asks for it', async () => {
    const asked = await linkedChat();
    const quiet = await linkedChat();
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: asked.cookie },
      payload: { notifyVisitTelegram: 'ring' },
    });
    const sent: Array<{ address: string; text: string; silent: boolean }> = [];
    const n = routed(sent);
    await n.push(onShelf('Mittens', 'print_finished', 'visit'));
    await n.stop();
    expect(sent.map((message) => message.address)).toEqual([String(asked.chatId)]);
    expect(sent[0]?.silent).toBe(false);
    expect(sent.some((message) => message.address === String(quiet.chatId))).toBe(false);
  });

  it('keeps the dispatcher shelf out of a group chat unless the group asks for it', async () => {
    const group = await linkedChat({ chatKind: 'group' });
    const sent: Array<{ address: string; text: string; silent: boolean }> = [];
    const n = routed(sent);
    await n.push(onShelf('Socks', 'visit_declined', 'dispatcher'));
    await n.stop();
    expect(sent.filter((message) => message.address === String(group.chatId))).toEqual([]);

    await t.app.inject({
      method: 'PUT',
      url: `/api/channel-links/telegram/${group.chatId}/settings`,
      cookies: { pb_session: group.cookie },
      payload: { dayThread: 'off', shelves: { dispatcher: 'silent' } },
    });
    await n.push(onShelf('Socks', 'visit_declined', 'dispatcher'));
    await n.stop();
    expect(sent.filter((message) => message.address === String(group.chatId))).toMatchObject([
      { silent: true },
    ]);
  });

  it('lets a single kind ring apart from its silent shelf', async () => {
    const { chatId, cookie } = await linkedChat();
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: cookie },
      payload: { notifyNowTelegram: 'silent', notifyKinds: 'print_failed:telegram=ring' },
    });
    const sent: Array<{ address: string; text: string; silent: boolean }> = [];
    const n = routed(sent);
    await n.push(onShelf('Tiger', 'print_paused', 'now'));
    await n.push(onShelf('Ginger', 'print_failed', 'now'));
    await n.stop();
    expect(
      sent
        .filter((message) => message.address === String(chatId))
        .map((message) => [message.text, message.silent]),
    ).toEqual([
      ['Tiger: print paused', true],
      ['Ginger: print failed', false],
    ]);
  });
});

describe('Notifier folding in a group chat (load test of 30.11, fix 8)', () => {
  it('folds a burst of warnings into one message and joins one that returns', async () => {
    const group = await linkedChat({ chatKind: 'group' });
    let now = Date.parse('2026-10-26T10:00:00Z');
    const sent: string[] = [];
    const edits: string[] = [];
    const n = new Notifier({
      links: new LinkCache(client, 0),
      clock: { now: () => new Date(now) },
      send: async (address, text) => {
        if (address === String(group.chatId)) sent.push(text);
        return { message_id: sent.length };
      },
      edit: async (address, _id, text) => {
        if (address === String(group.chatId)) edits.push(text);
      },
    });
    const cats = ['Mittens', 'Socks', 'Luna', 'Ginger', 'Patches', 'Oreo', 'Pumpkin', 'Smokey'];
    const warn = (name: string, reason: string): FarmEvent => ({
      ...event(name, 'printer_warning'),
      printerId: `shelf-b-${name}`,
      reason,
      shelf: 'now',
    });
    // Ten printers on "Shelf B" warn within a minute, for two causes: one message.
    for (const [index, name] of [...cats, 'Salem', 'Nala'].entries()) {
      now = Date.parse('2026-10-26T10:00:00Z') + index * 5_000;
      await n.push(warn(name, index % 2 === 0 ? 'driver_overheating' : 'host_overheating'));
    }
    await n.stop();
    expect(sent).toHaveLength(1);
    expect(edits.at(-1)?.split('\n')[0]).toBe('10 notifications:');

    // Mittens warns again five minutes later: it joins the message, nothing new rings.
    now = Date.parse('2026-10-26T10:05:00Z');
    await n.push(warn('Mittens', 'driver_overheating'));
    await n.stop();
    expect(sent).toHaveLength(1);

    // Socks warns of something new: that is news.
    await n.push(warn('Socks', 'mcu_overheating'));
    await n.stop();
    expect(sent).toHaveLength(2);
  });
});
