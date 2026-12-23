import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import {
  askStopButtonData,
  type QuestionAnswer,
  type QuestionSubject,
} from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { pictureFrom } from './picture.ts';

const SOCKS = 701;
const STRANGER = 799;
const GROUP = -710;

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
const sessions: Record<string, string> = {};
const errors: unknown[] = [];
/** What the messages of the notifier are about, by chat and message. */
const subjects = new Map<string, QuestionSubject>();

/** What the farm was asked: the address, whose question, the question, and what went with it. */
let asked: {
  address: string;
  actor: string | null;
  question: string;
  subject?: unknown;
  photo?: string;
}[] = [];
/** Which questions the farm answers. */
let serving: { farm: string | null; docs: string | null; photos: boolean };
/** Pictures the farm's server has besides its own. */
const pictures = new Map<string, Uint8Array>();
let respond: () => Promise<Response> | Response;

const plain = (text: string | null | undefined): QuestionAnswer['answerParts'] =>
  text == null ? [] : [{ kind: 'paragraph', spans: [{ text, bold: false, path: null }] }];
const saying = (over: Partial<QuestionAnswer>) =>
  Response.json({
    outcome: 'answered',
    answer: null,
    answerParts: plain(over.answer),
    advice: null,
    adviceParts: plain(over.advice),
    cameras: [],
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
  if (pathname === '/api/questions') return Response.json(serving);
  if (!pathname.endsWith('/questions')) return fetch(request);
  const { takesProposals: _, ...body } = (await request.json()) as {
    question: string;
    takesProposals?: boolean;
  };
  asked.push({
    address: decodeURIComponent(pathname.split('/').at(-2) ?? ''),
    actor: searchParams.get('actor'),
    ...body,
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
  const apiToken: string = token.json().token;
  const client = createPlasticBarrelClient(baseUrl, {
    token: apiToken,
    fetch: farmFetch,
  });
  telegram = await FakeTelegram.start();
  bot = createBot({
    token: '123:questions',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 60_000),
    webUrl: 'https://farm.example',
    picture: async (path) => {
      return pictures.get(path) ?? pictureFrom({ apiUrl: baseUrl, apiToken })(path);
    },
    subjectAt: (address, messageId) => subjects.get(`${address}/${messageId}`) ?? null,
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
  serving = { farm: 'Cat AI', docs: 'Cat AI', photos: true };
  respond = () => saying({ answer: 'Mia is free.' });
});

describe('questions in a private chat', () => {
  it('asks the farm what someone writes, and answers under that message', async () => {
    respond = () => saying({ answer: 'Press Add Spoolman.', pages: [page] });
    const answer = await reply(SOCKS, 'how do I connect Spoolman?');
    expect(asked).toEqual([
      { address: String(SOCKS), actor: null, question: 'how do I connect Spoolman?' },
    ]);
    expect(answer.text).toBe('Press Add Spoolman.\nConnect Spoolman');
    expect(answer.entities).toEqual([
      { type: 'text_link', offset: 20, length: 16, url: `https://farm.example${page.path}` },
    ]);
    expect(answer.replyTo).not.toBeNull();
    expect(answer.silent).toBe(false);
  });

  it('shows bold words as bold, and sends the pictures after the answer', async () => {
    const shown = (path: string, alt: string): QuestionAnswer['answerParts'][number] => ({
      kind: 'picture',
      picture: { path, alt, width: 3, height: 2 },
    });
    pictures.set('/docs/wand.png', Buffer.from('a cat wand'));
    respond = () =>
      saying({
        answer: 'Press <Load>',
        answerParts: [
          {
            kind: 'paragraph',
            spans: [
              { text: 'Press ', bold: false, path: null },
              { text: '<Load>', bold: true, path: null },
            ],
          },
          shown('/docs/gone.png', 'Gone'),
          shown('/docs/wand.png', 'The wand'),
        ],
      });
    const before = telegram.sent.length;
    const answer = await reply(SOCKS, 'how do I load it?');
    expect(answer.text).toBe('Press <Load>');
    expect(answer.entities).toEqual([{ type: 'bold', offset: 6, length: 6 }]);
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(2), 3_000);
    const photo = sentTo(SOCKS, before)[1];
    expect(photo).toMatchObject({ text: 'The wand', silent: true });
    expect(Buffer.from(photo?.photo ?? []).toString()).toBe('a cat wand');
    // One that did not come is left out, and the answer stands.
    expect(errors).toHaveLength(1);
  });

  it('sends the picture of a part, which the bot opens with its own token', async () => {
    const part = await t.parts.create('Wand handle');
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const saved = await t.app.inject({
      method: 'PUT',
      url: `/api/parts/${part.id}/picture`,
      cookies: { pb_session: sessions.whiskers as string },
      headers: { 'content-type': 'image/png' },
      payload: png,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const picture = {
      path: `/api/images/${saved.json().imageId}`,
      alt: part.name,
      width: null,
      height: null,
    };
    const answerParts = [...plain('A handle.'), { kind: 'picture' as const, picture }];
    respond = () => saying({ answer: 'A handle.', answerParts });
    const before = telegram.sent.length;
    await reply(SOCKS, 'what is a wand handle?');
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(2), 3_000);
    const photo = sentTo(SOCKS, before)[1];
    expect(photo?.text).toBe('Wand handle');
    expect(Buffer.from(photo?.photo ?? [])).toEqual(png);
    expect(errors).toEqual([]);
  });

  const seen = {
    printer: 'Luna',
    image: `data:image/jpeg;base64,${Buffer.from('a cat').toString('base64')}`,
    width: 4,
    height: 3,
    takenAt: '2026-12-22T12:39:50Z',
    failure: null,
  };

  it('sends what a camera saw after the answer, with the time it was taken', async () => {
    respond = () => saying({ answer: 'Luna is free.', cameras: [seen] });
    const before = telegram.sent.length;
    expect((await reply(SOCKS, 'show me Luna')).text).toBe('Luna is free.');
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(2), 3_000);
    const photo = sentTo(SOCKS, before)[1];
    expect(photo?.text).toMatch(/^Luna’s camera, 22\/12, \d\d:39$/);
    expect(photo?.silent).toBe(true);
    expect(Buffer.from(photo?.photo ?? []).toString()).toBe('a cat');
  });

  it('sends a camera’s picture under the question when there are no words with it', async () => {
    respond = () => saying({ cameras: [seen] });
    const before = telegram.sent.length;
    const photo = await reply(SOCKS, 'show me Luna');
    expect(photo.text).toMatch(/^Luna’s camera/);
    expect(photo.photo).toBeDefined();
    expect(photo.replyTo).not.toBeNull();
    expect(photo.silent).toBe(false);
    expect(sentTo(SOCKS, before)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('says so when Telegram does not take the picture', async () => {
    respond = () => saying({ cameras: [seen] });
    telegram.refusePhotos = 1;
    expect((await reply(SOCKS, 'show me Luna')).text).toBe(
      'The picture from Luna’s camera could not be sent.',
    );
    expect(errors).toHaveLength(1);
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

describe('a photo with a question', () => {
  const PIXELS = Buffer.from('a cat wand, up close');
  const photo = (chatId: number, options: Parameters<FakeTelegram['sendMedia']>[2] = {}) =>
    telegram.sendMedia(chatId, 'photo', {
      ...(chatId < 0 ? { chatType: 'group' as const } : {}),
      ...options,
    });
  /** Sends the photo and gives the bot's next message in the chat. */
  async function answerTo(chatId: number, options: Parameters<FakeTelegram['sendMedia']>[2]) {
    const before = telegram.sent.length;
    photo(chatId, options);
    await vi.waitFor(() => expect(sentTo(chatId, before)).not.toHaveLength(0), 3_000);
    return sentTo(chatId, before)[0]?.text;
  }

  beforeAll(() => {
    telegram.files.set('photo-1280.jpg', PIXELS);
  });

  it('asks the caption, with the largest size an AI reads', async () => {
    expect(await answerTo(SOCKS, { caption: 'why are there gaps?' })).toBe('Mia is free.');
    expect(asked).toEqual([
      {
        address: String(SOCKS),
        actor: null,
        question: 'why are there gaps?',
        photo: PIXELS.toString('base64'),
      },
    ]);
    expect(await answerTo(SOCKS, { caption: '/ask and here?' })).toBe('Mia is free.');
    expect(asked[1]?.question).toBe('and here?');
  });

  it('asks for a question when the photo has none, once for an album', async () => {
    const NEEDS = 'To ask about a photo, send it with your question as the caption.';
    expect(await answerTo(SOCKS, {})).toBe(NEEDS);
    expect(await answerTo(SOCKS, { caption: '/ask' })).toBe(NEEDS);
    expect(await answersTo(SOCKS, () => photo(SOCKS, { album: 'cats' }))).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('counts in a group only with /ask', async () => {
    expect(await answerTo(GROUP, { caption: '/ask why the gaps?', fromId: SOCKS })).toBe(
      'Mia is free.',
    );
    expect(asked).toMatchObject([{ actor: String(SOCKS), question: 'why the gaps?' }]);
    for (const caption of [undefined, 'why the gaps?', '/ask@tom_bot why?', '/asking']) {
      const send = () => photo(GROUP, caption === undefined ? {} : { caption });
      expect(await answersTo(GROUP, send), caption).toEqual([]);
    }
    expect(asked).toHaveLength(1);
  });

  it('takes no other command from a caption', async () => {
    expect(await answersTo(SOCKS, () => photo(SOCKS, { caption: '/status' }))).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('says why a photo cannot go', async () => {
    const refusals = {
      photos_not_allowed: /^Photos in questions are switched off on this farm/,
      photos_not_supported: /AI connection does not take photos/,
      photo_not_jpeg: /^The photo could not be read/,
    };
    for (const [code, said] of Object.entries(refusals)) {
      respond = () => Response.json({ code, error: code }, { status: 409 });
      expect(await answerTo(SOCKS, { caption: 'why?' }), code).toMatch(said);
    }
  });

  it('says so when the photo does not come from Telegram, and asks nothing', async () => {
    telegram.files.clear();
    try {
      expect(await answerTo(SOCKS, { caption: 'why?' })).toMatch(/^The photo could not be read/);
      expect(asked).toEqual([]);
      expect(errors).toHaveLength(1);
    } finally {
      telegram.files.set('photo-1280.jpg', PIXELS);
    }
  });

  it('is left alone while questions are off, and an asked one hears so', async () => {
    serving = { farm: null, docs: null, photos: false };
    expect(await answersTo(SOCKS, () => photo(SOCKS))).toEqual([]);
    expect(await answerTo(SOCKS, { caption: 'why the gaps?' })).toBe(
      'Questions are switched off on this farm.',
    );
    expect(asked).toEqual([]);
  });
});

describe('a question in reply to a message about a printer', () => {
  const LUNA: QuestionSubject = { type: 'printer', id: crypto.randomUUID() };
  const say = async (replyTo: number, text: string) => {
    const before = telegram.sent.length;
    telegram.say(SOCKS, text, 'en', 'private', { replyTo });
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).not.toHaveLength(0), 3_000);
    return sentTo(SOCKS, before)[0] as (typeof telegram.sent)[number];
  };

  it('is about that printer, and so is a question in reply to the answer', async () => {
    subjects.set(`${SOCKS}/9001`, LUNA);
    respond = () => saying({ advice: 'Check the belt.' });
    const answer = await say(9001, 'why did it stop?');
    expect(answer.text).toBe('General advice from the AI. It may be wrong:\nCheck the belt.');
    await say(answer.messageId, 'and then what?');
    await say(9002, 'what is free now?');
    expect(asked.map(({ subject }) => subject)).toEqual([LUNA, LUNA, undefined]);
  });

  it('is asked without the printer while only how-to questions are answered', async () => {
    subjects.set(`${SOCKS}/9001`, LUNA);
    respond = () =>
      asked.at(-1)?.subject === undefined
        ? saying({ answer: 'Press Pause.' })
        : saying({ outcome: 'farm_off' });
    expect((await say(9001, 'how do I pause?')).text).toBe('Press Pause.');
    expect(asked).toHaveLength(2);
  });

  it('says so when the printer is gone', async () => {
    subjects.set(`${SOCKS}/9001`, LUNA);
    respond = () => Response.json({ code: 'subject_not_found', error: '' }, { status: 404 });
    expect((await say(9001, 'why did it stop?')).text).toMatch(/^That printer is not there/);
  });
});

describe('Explain under a stop the farm has no text for', () => {
  const PRINTER = crypto.randomUUID();
  const DATA = askStopButtonData(PRINTER);

  it('asks the AI why it stopped, and says that the AI answers', async () => {
    respond = () => saying({ advice: 'Check the fan.' });
    const before = telegram.sent.length;
    telegram.press(SOCKS, 9003, DATA);
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(1), 3_000);
    expect(asked).toEqual([
      {
        address: String(SOCKS),
        actor: null,
        question: 'Why did this printer stop, and what should I check?',
        subject: { type: 'printer', id: PRINTER },
      },
    ]);
    expect(sentTo(SOCKS, before)[0]).toMatchObject({
      replyTo: 9003,
      text: 'The farm has no explanation of its own for this stop, so the AI answers.\n\nGeneral advice from the AI. It may be wrong:\nCheck the fan.',
    });
  });

  it('does not say that the AI answers when it does not', async () => {
    respond = () => saying({ outcome: 'failed', answer: null, reason: 'unreachable' });
    const before = telegram.sent.length;
    telegram.press(SOCKS, 9005, DATA);
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(1), 3_000);
    expect(sentTo(SOCKS, before)[0]?.text).toMatch(/^The AI did not answer/);
  });

  it('asks once while the answer is on its way', async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    respond = () => promise;
    const before = telegram.sent.length;
    const presses = [1, 2].map(() => telegram.press(SOCKS, 9004, DATA));
    await vi.waitFor(() => expect(presses.every((id) => telegram.handled(id))).toBe(true), 3_000);
    resolve(saying({ advice: 'Check the fan.' }));
    await vi.waitFor(() => expect(sentTo(SOCKS, before)).toHaveLength(1), 3_000);
    expect(asked).toHaveLength(1);
  });

  it('asks as the person who pressed in a group, and refuses someone unlinked', async () => {
    const before = telegram.sent.length;
    const refused = telegram.press(GROUP, 9005, DATA, { chatType: 'group', fromId: STRANGER });
    telegram.press(GROUP, 9005, DATA, { chatType: 'group', fromId: SOCKS });
    await vi.waitFor(() => expect(sentTo(GROUP, before)).toHaveLength(1), 3_000);
    expect(asked).toMatchObject([{ address: String(GROUP), actor: String(SOCKS) }]);
    expect(telegram.answers.find(({ id }) => id === refused)?.alert).toBe(true);
  });
});
