import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram, type MediaKind } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let viewerCookie: string;
let baseUrl: string;
let botToken: string;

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

const MEDIA: MediaKind[] = ['photo', 'sticker', 'voice', 'video', 'document'];

/**
 * Everything the bot sent to the chat after `send` ran. A /help sent last marks the end: updates
 * are handled in order, so once its answer arrives, the bot has handled whatever came before.
 */
async function answersTo(
  chatId: number,
  send: () => void,
  chatType: 'private' | 'group' = 'private',
): Promise<string[]> {
  const before = telegram.sent.length;
  send();
  await reply(chatId, '/help', 'en', chatType);
  return telegram.sent
    .slice(before)
    .filter((m) => m.chatId === chatId)
    .map((m) => m.text)
    .slice(0, -1);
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
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  botToken = token.json().token;
  const client = createPlasticBarrelClient(baseUrl, { token: botToken });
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

  it('links a chat from a deep link, which arrives as /start CODE', async () => {
    const code = await codeFor(viewerCookie);
    expect(await reply(514, `/start ${code}`, 'uk')).toMatch(/socks/);
    const link = (await t.channels.listLinks('telegram')).find((l) => l.address === '514');
    expect(link).toMatchObject({ chatKind: 'private', locale: 'uk' });
    expect(await reply(515, `/start ${code}`)).toMatch(/unknown|expired/i);
  });

  it('answers a plain /start with the help text', async () => {
    const text = await reply(516, '/start');
    expect(text).toMatch(/\/link/);
    expect(text).not.toMatch(/unknown|expired/i);
  });

  it('asks for the code after /link without one, and takes the next message as the code', async () => {
    expect(await reply(522, '/link')).toBe('Send the link code from Plastic Barrel.');
    const code = await codeFor(viewerCookie);
    expect(await reply(522, code)).toMatch(/socks/);
    // The chat is linked now, so plain text gets its help, not another link.
    expect(await reply(522, 'hello')).toMatch(/Commands:/);
  });

  it('rejects a wrong code', async () => {
    expect(await reply(503, '/link AAAAAAAA')).toMatch(/unknown|expired/i);
  });

  it('answers status for a linked chat, the next visits included', async () => {
    const answer = await reply(502, '/status');
    expect(answer).toMatch(/^Auto starts: off\nPrinters: /);
    expect(answer).toMatch(/\nNext visits: none today or tomorrow$/);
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
    await t.accounts.createRole('listener', {
      labels: { en: 'Listener' },
      permissions: ['notifications.view'],
    });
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
    expect(await reply(508, '/status', 'en')).toMatch(/^Автозапуск: вимкнено\nПринтери: /);
    expect(await reply(508, '/link CATNIP', 'en')).toMatch(/^Код невідомий/);
    expect(await reply(508, '/link', 'en')).toBe('Надішліть код прив’язки з Plastic Barrel.');
  });

  it('confirms a link and gives help in the language of its user, not of the sender’s app', async () => {
    await t.createUser('biscuit', 'purr-purr-mew', ['viewer']);
    const cookie = await t.login('biscuit', 'purr-purr-mew');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: cookie },
      payload: { language: 'uk' },
    });
    const code = await codeFor(cookie);
    expect(await reply(520, `/link ${code}`, 'en')).toMatch(/^Прив’язано до biscuit/);
    expect(await reply(520, '/help', 'en')).toMatch(/^Я надсилаю/);
  });

  it('lists the commands of a linked chat in /help instead of asking it to link', async () => {
    const help = await reply(520, '/help', 'en');
    expect(help).toMatch(/\/status — Стан принтерів/);
    expect(help).toMatch(/\/dropby/);
    expect(help).toMatch(/\/unlink/);
    expect(help).not.toMatch(/\/link КОД/);
  });

  it('lists only the group commands in /help of a linked group', async () => {
    const code = await codeFor(viewerCookie);
    await reply(-522, `/link ${code}`, 'en', 'group');
    const help = await reply(-522, '/help', 'en', 'group');
    expect(help).toMatch(/\/status — Printer states/);
    expect(help).toMatch(/\/confirm/);
    expect(help).not.toMatch(/\/dropby|\/leaving/);
  });

  it('gives a linked chat its own menu in the language of its user', async () => {
    const chatMenu = () =>
      telegram.menus.filter(
        (call) => JSON.stringify(call.scope) === JSON.stringify({ type: 'chat', chat_id: 520 }),
      );
    for (let i = 0; i < 300 && chatMenu().length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const [menu] = chatMenu();
    expect(menu?.method).toBe('setMyCommands');
    expect(menu?.commands.find((entry) => entry.command === 'status')?.description).toBe(
      'Стан принтерів',
    );
  });

  it('gives a linked group the group menu', async () => {
    const code = await codeFor(viewerCookie);
    await reply(-521, `/link ${code}`, 'en', 'group');
    const menu = telegram.menus.find(
      (call) => JSON.stringify(call.scope) === JSON.stringify({ type: 'chat', chat_id: -521 }),
    );
    expect(menu?.commands.map((entry) => entry.command)).toEqual([
      'status',
      'ask',
      'confirm',
      'link',
      'unlink',
      'help',
    ]);
  });

  it('takes the chat’s own menu away when it unlinks', async () => {
    await reply(520, '/unlink', 'en');
    const last = telegram.menus
      .filter(
        (call) => JSON.stringify(call.scope) === JSON.stringify({ type: 'chat', chat_id: 520 }),
      )
      .at(-1);
    expect(last?.method).toBe('deleteMyCommands');
  });

  it('unlinks a chat', async () => {
    expect(await reply(502, '/unlink')).toMatch(/unlinked/i);
    expect(await reply(502, '/status')).toMatch(/\/link/);
  });

  it('says nothing to photos, stickers, voice, video or documents in an unknown chat', async () => {
    for (const kind of MEDIA) {
      expect(await answersTo(509, () => telegram.sendMedia(509, kind)), kind).toEqual([]);
    }
  });

  it('says nothing to photos, stickers, voice, video or documents in a linked chat', async () => {
    const code = await codeFor(viewerCookie);
    await reply(510, `/link ${code}`);
    for (const kind of MEDIA) {
      expect(await answersTo(510, () => telegram.sendMedia(510, kind)), kind).toEqual([]);
    }
    const group = await codeFor(viewerCookie);
    await reply(-511, `/link ${group}`, 'en', 'group');
    expect(
      await answersTo(
        -511,
        () => telegram.sendMedia(-511, 'sticker', { chatType: 'group' }),
        'group',
      ),
    ).toEqual([]);
  });

  it('does not take a command from a photo caption', async () => {
    expect(
      await answersTo(512, () => telegram.sendMedia(512, 'photo', { caption: '/status' })),
    ).toEqual([]);
  });

  it('says nothing when a message is edited, even into a command', async () => {
    for (const text of ['hello again, cat bot', '/start', '/status']) {
      expect(await answersTo(514, () => telegram.editMessage(514, text)), text).toEqual([]);
    }
  });

  it('says nothing to channel posts with photos, stickers, voice, video or documents', async () => {
    for (const kind of MEDIA) {
      const post = () => telegram.sendMedia(-100515, kind, { chatType: 'channel' });
      expect(await answersTo(-100515, post), kind).toEqual([]);
    }
    const captioned = () =>
      telegram.sendMedia(-100515, 'photo', { caption: '/status', chatType: 'channel' });
    expect(await answersTo(-100515, captioned)).toEqual([]);
  });

  it('still answers plain text with the help text', async () => {
    expect(await reply(513, 'hello, cat bot')).toMatch(/\/link/);
  });
});

describe('/unlink when plastic-barrel refuses it', () => {
  it('says the link stays instead of claiming it is gone', async () => {
    const own = await FakeTelegram.start();
    // The core answers everything as usual, apart from the unlink itself.
    const refusingDelete: typeof fetch = (input, init) =>
      input instanceof Request && input.method === 'DELETE'
        ? Promise.resolve(new Response('{}', { status: 500 }))
        : fetch(input, init);
    const client = createPlasticBarrelClient(baseUrl, { token: botToken, fetch: refusingDelete });
    const stubborn = createBot({
      token: '123:stubborn',
      apiRoot: own.apiRoot,
      client,
      links: new LinkCache(client, 60_000),
    });
    void stubborn.start();
    const answer = async (text: string) => {
      const before = own.sent.length;
      own.say(602, text, 'en');
      for (let i = 0; i < 300; i++) {
        const message = own.sent.slice(before).find((m) => m.chatId === 602);
        if (message !== undefined) return message.text;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`No reply to "${text}"`);
    };
    try {
      await answer(`/link ${await codeFor(viewerCookie)}`);
      expect(await answer('/unlink')).toBe('Plastic Barrel did not answer. Try again later.');
      const links = await t.channels.listLinks('telegram');
      expect(links.some((link) => link.address === '602')).toBe(true);
    } finally {
      await stubborn.stop();
      await own.stop();
    }
  });
});

describe('bot commands while plastic-barrel cannot be reached', () => {
  it('says so instead of staying silent, and reports the failure', async () => {
    const offline = await FakeTelegram.start();
    // Nothing listens on port 9 here, so every call to the core fails before an answer.
    const client = createPlasticBarrelClient('http://127.0.0.1:9', { token: 'pb_laser-mouse' });
    const errors: unknown[] = [];
    const lonely = createBot({
      token: '123:offline',
      apiRoot: offline.apiRoot,
      client,
      links: new LinkCache(client, 60_000),
      onError: (error) => errors.push(error),
    });
    void lonely.start();
    try {
      offline.say(601, '/status', 'en');
      let answer: string | undefined;
      for (let i = 0; i < 300 && answer === undefined; i++) {
        answer = offline.sent.find((m) => m.chatId === 601)?.text;
        if (answer === undefined) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(answer).toBe('Plastic Barrel did not answer. Try again later.');
      expect(errors).toHaveLength(1);
    } finally {
      await lonely.stop();
      await offline.stop();
    }
  });
});
