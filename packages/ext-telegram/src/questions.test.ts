import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import type { QuestionAnswer } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

const SOCKS = 701;
const STRANGER = 799;
const GROUP = -710;

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
const sessions: Record<string, string> = {};
const errors: unknown[] = [];

/** What the farm was asked: the address, whose question, and the question. */
let asked: { address: string; actor: string | null; question: string }[] = [];
let respond: () => Promise<Response> | Response;

const saying = (over: Partial<QuestionAnswer>) =>
  Response.json({
    outcome: 'answered',
    answer: null,
    advice: null,
    pages: [],
    retryAt: null,
    reason: null,
    ...over,
  });

const page = {
  title: 'Connect Spoolman',
  heading: 'Add Spoolman',
  path: '/docs/getting-started/spoolman#add',
};

/** The core answers everything as usual, apart from the questions. */
const farmFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname, searchParams } = new URL(request.url);
  if (!pathname.endsWith('/questions')) return fetch(request);
  asked.push({
    address: decodeURIComponent(pathname.split('/').at(-2) ?? ''),
    actor: searchParams.get('actor'),
    question: ((await request.json()) as { question: string }).question,
  });
  return respond();
};

async function code(who: string): Promise<string> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: sessions[who] as string },
    payload: { channel: 'telegram' },
  });
  return response.json().code;
}

const sentTo = (chatId: number, from: number) =>
  telegram.sent.slice(from).filter((message) => message.chatId === chatId);

/** Says something and gives the bot's next message in the chat. */
async function reply(chatId: number, text: string, from?: number) {
  const before = telegram.sent.length;
  telegram.say(chatId, text, 'en', chatId < 0 ? 'group' : 'private', {
    ...(from === undefined ? {} : { fromId: from }),
  });
  await vi.waitFor(() => expect(sentTo(chatId, before), text).not.toHaveLength(0), 3_000);
  return sentTo(chatId, before)[0] as (typeof telegram.sent)[number];
}

/** What the bot said in the chat to something it may leave alone; a command after it marks the end. */
async function answersTo(chatId: number, send: () => void, from?: number): Promise<string[]> {
  const before = telegram.sent.length;
  send();
  await reply(chatId, '/help', from);
  return sentTo(chatId, before)
    .map((message) => message.text)
    .slice(0, -1);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  sessions.whiskers = await t.login('whiskers', 'purr-purr');
  sessions.socks = await t.login('socks', 'meow-meow');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: sessions.whiskers },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, {
    token: token.json().token,
    fetch: farmFetch,
  });
  telegram = await FakeTelegram.start();
  bot = createBot({
    token: '123:questions',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 60_000),
    webUrl: 'https://farm.example',
    onError: (error) => errors.push(error),
  });
  void bot.start();
  respond = () => saying({});
  await reply(SOCKS, `/link ${await code('socks')}`);
  await reply(GROUP, `/link ${await code('whiskers')}`);
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

beforeEach(() => {
  asked = [];
  errors.length = 0;
  respond = () => saying({ answer: 'Mia is free.' });
});

describe('questions in a private chat', () => {
  it('asks the farm what someone writes, and answers under that message', async () => {
    respond = () => saying({ answer: 'Press Add Spoolman.', pages: [page] });
    const answer = await reply(SOCKS, 'how do I connect Spoolman?');
    expect(asked).toEqual([
      { address: String(SOCKS), actor: null, question: 'how do I connect Spoolman?' },
    ]);
    expect(answer.text).toBe(
      'Press Add Spoolman.\nConnect Spoolman: https://farm.example/docs/getting-started/spoolman#add',
    );
    expect(answer.replyTo).not.toBeNull();
    expect(answer.silent).toBe(false);
  });

  it('takes /ask with the question after it, and explains itself without one', async () => {
    expect((await reply(SOCKS, '/ask Luna')).text).toBe('Mia is free.');
    expect(asked.map(({ question }) => question)).toEqual(['Luna']);
    expect((await reply(SOCKS, '/ask')).text).toMatch(/^Write a question after the command/);
    expect(asked).toHaveLength(1);
  });

  it('gives thanks and unknown commands the help text', async () => {
    for (const text of ['thanks', '👍', '/dance with me']) {
      expect((await reply(SOCKS, text)).text, text).toMatch(/^I send notifications/);
    }
    expect(asked).toEqual([]);
  });

  it('does not ask a link code, a typed time or a command', async () => {
    const question = await reply(SOCKS, '/leaving');
    const other = question.buttons.find((button) => button.text === 'Other time…');
    telegram.press(SOCKS, question.messageId, other?.data ?? '');
    await vi.waitFor(() => expect(telegram.edits.at(-1)?.text).toMatch(/^Write when you leave/));
    expect((await reply(SOCKS, 'soon, I think')).text).toMatch(/^Write when you leave/);
    expect((await reply(SOCKS, '18:00')).text).toMatch(/^Noted/);
    await reply(SOCKS, '/leaving 18:00');
    await reply(SOCKS, '/link');
    await reply(SOCKS, 'NOT A CODE');
    expect(asked).toEqual([]);
  });

  it('asks nothing about a reset link sent alone, nor about /password', async () => {
    const link = `https://farm.example/reset-password#pb_${'x'.repeat(43)}`;
    expect((await reply(SOCKS, link)).text).toMatch(/^I send notifications/);
    await reply(SOCKS, '/password');
    await reply(SOCKS, '/password what is it');
    expect(asked).toEqual([]);
  });

  it('gives free text the help while questions are off, and says so to /ask', async () => {
    respond = () => saying({ outcome: 'not_used' });
    expect((await reply(SOCKS, 'what is free now')).text).toMatch(/^I send notifications/);
    expect((await reply(SOCKS, '/ask what is free')).text).toBe(
      'Questions are switched off on this farm.',
    );
  });

  it('tells a chat that is not linked how to link, and asks nothing', async () => {
    expect((await reply(STRANGER, 'what is free now?')).text).toMatch(/\/link/);
    expect((await reply(STRANGER, '/ask what is free now?')).text).toMatch(/\/link/);
    expect(asked).toEqual([]);
  });

  it('says why there is no answer', async () => {
    respond = () => Response.json({ error: 'missing_permission' }, { status: 403 });
    expect((await reply(SOCKS, 'what is free now?')).text).toBe(
      'Your account cannot ask questions.',
    );
    expect((await reply(SOCKS, `why ${'purr '.repeat(250)}`)).text).toMatch(/too long/);
    respond = () => Response.json({}, { status: 500 });
    expect((await reply(SOCKS, 'what is free now?')).text).toBe(
      'Plastic Barrel did not answer. Try again later.',
    );
    expect(errors).toHaveLength(1);
  });

  it('keeps answering commands and shows "typing…" while a question waits', async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    respond = () => promise;
    const typed = telegram.actions.length;
    const before = telegram.sent.length;
    telegram.say(SOCKS, 'what is free now?');
    expect((await reply(SOCKS, '/ask')).text).toMatch(/^Write a question/);
    expect(sentTo(SOCKS, before)).toHaveLength(1);
    expect(telegram.actions.slice(typed)).toEqual([{ chatId: SOCKS, action: 'typing' }]);
    await vi.waitFor(() => expect(telegram.actions.length).toBe(typed + 2), 6_000);
    resolve(saying({ answer: 'Mia is free.' }));
    await vi.waitFor(() => expect(sentTo(SOCKS, before).at(-1)?.text).toBe('Mia is free.'));
  }, 15_000);
});

describe('questions in a group', () => {
  it('takes /ask and a mention as the person who wrote it', async () => {
    expect((await reply(GROUP, '/ask@cat_bot what is free?', SOCKS)).text).toBe('Mia is free.');
    expect((await reply(GROUP, '@Cat_Bot, what is free?', SOCKS)).text).toBe('Mia is free.');
    expect((await reply(GROUP, 'and Luna, @cat_bot ?', SOCKS)).text).toBe('Mia is free.');
    expect(asked).toEqual(
      ['what is free?', 'what is free?', 'and Luna, ?'].map((question) => ({
        address: String(GROUP),
        actor: String(SOCKS),
        question,
      })),
    );
  });

  it('leaves everything else people say alone', async () => {
    for (const text of ['what is free now?', 'thanks', '/dance now', '@tom_cat what is free?']) {
      expect(await answersTo(GROUP, () => telegram.say(GROUP, text, 'en', 'group')), text).toEqual(
        [],
      );
    }
    const photo = () =>
      telegram.sendMedia(GROUP, 'photo', { caption: '@cat_bot what is this?', chatType: 'group' });
    expect(await answersTo(GROUP, photo)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('explains itself to a bare mention', async () => {
    expect((await reply(GROUP, '@cat_bot', SOCKS)).text).toMatch(/^Write a question/);
  });

  it('asks someone without a linked chat to link it', async () => {
    expect((await reply(GROUP, '/ask what is free?', STRANGER)).text).toMatch(
      /^Link your own chat/,
    );
    expect(asked).toEqual([]);
  });
});
