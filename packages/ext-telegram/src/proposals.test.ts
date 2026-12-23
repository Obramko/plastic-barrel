import { ChannelRecord, type Proposal } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram, type SaidOptions } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { ProposalMessages } from './proposals.ts';

const SOCKS = 801;
const GROUP = -810;
const STRANGER = 899;
/** How long the bot waits for more forwarded messages in these tests. */
const SETTLE_MS = 60;

const at = (minutes: number) => new Date(Date.parse('2026-12-23T10:00:00Z') + minutes * 60_000);
let now = at(0);

type Answer = { revision: number; choice: string } | { text: string };

/** The farm as the bot sees it: what it was asked, and what it says to that. */
const farm = {
  asked: [] as Record<string, unknown>[],
  answered: [] as { id: string; body: Answer }[],
  recorded: [] as Record<string, unknown>[],
  since: [] as string[],
  respond: (() => ({})) as (body: Record<string, unknown>) => object | Promise<object>,
  take: (() => ({})) as (id: string, body: Answer) => object | Response | Promise<object>,
  news: [] as object[],
};

const linked = (address: number) => ({
  address: String(address),
  userId: '55555555-5555-4555-8555-555555555555',
  username: 'socks',
  permissions: ['commands.give'],
  locale: 'en',
  chatKind: address < 0 ? 'group' : 'private',
  notify: true,
  actor: address < 0 ? null : String(address),
  title: null,
  language: 'en',
  timeZone: 'UTC',
  groupS: 0,
  closedMessages: 'leave',
});

const answer = (over: object) => ({
  outcome: 'answered',
  answer: null,
  answerParts: [],
  advice: null,
  adviceParts: [],
  cameras: [],
  pages: [],
  retryAt: null,
  reason: null,
  proposals: [],
  needsForwarded: false,
  ...over,
});
const saying = (text: string) =>
  answer({
    answer: text,
    answerParts: [{ kind: 'paragraph', spans: [{ text, bold: false, path: null }] }],
  });
const proposing = (...proposals: Proposal[]) => answer({ outcome: 'proposed', proposals });

let ids = 0;
/** A question of the farm with an answer it recommends. */
function question(over: Partial<Proposal> = {}): Proposal {
  ids += 1;
  return {
    id: `44444444-4444-4444-8444-${String(ids).padStart(12, '0')}`,
    revision: 0,
    state: 'asking',
    text: 'Is it for the order "Holiday wands"?',
    rows: [
      [
        { choice: '0', label: 'For the order', recommended: true, tone: null },
        { choice: '1', label: 'Outside orders', recommended: false, tone: null },
      ],
      [{ choice: '2', label: 'Something else', recommended: false, tone: null }],
    ],
    awaits: null,
    ...over,
  };
}
const card = (of: Proposal, over: Partial<Proposal> = {}): Proposal => ({
  ...of,
  revision: of.revision + 1,
  state: 'ready',
  text: 'Add 20 handles to Night.',
  rows: [[{ choice: '0', label: 'Add', recommended: true, tone: null }]],
  awaits: null,
  ...over,
});

const fakeApi: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname, searchParams } = new URL(request.url);
  const body = request.method === 'GET' ? {} : ((await request.json()) as Record<string, unknown>);
  if (pathname === '/api/channel-links') return Response.json([linked(SOCKS), linked(GROUP)]);
  if (pathname === '/api/settings') return Response.json({ farm: { notificationGroupS: 0 } });
  if (pathname.endsWith('/questions')) {
    farm.asked.push(body);
    const said = await farm.respond(body);
    // The farm hears that nobody waits any more, as over a real connection.
    request.signal.throwIfAborted();
    return Response.json(said);
  }
  const answered = /\/proposals\/([^/]+)\/answers$/.exec(pathname);
  if (answered !== null) {
    const [, id = ''] = answered;
    farm.answered.push({ id, body: body as Answer });
    const said = await farm.take(id, body as Answer);
    return said instanceof Response ? said : Response.json({ taken: true, ...said });
  }
  if (pathname.endsWith('/proposals')) {
    farm.since.push(searchParams.get('since') ?? '');
    return Response.json({ proposals: farm.news });
  }
  if (pathname.endsWith('/messages') && request.method === 'POST') {
    farm.recorded.push(body);
    return Response.json({ message: { id: crypto.randomUUID() } }, { status: 201 });
  }
  if (pathname.includes('/messages/')) return new Response(null, { status: 204 });
  return Response.json({});
};

const client = createPlasticBarrelClient('http://farm.test', { token: 'pb_x', fetch: fakeApi });
const links = new LinkCache(client, 60_000);
const clock = { now: () => now };
const errors: unknown[] = [];
const onError = (error: unknown) => void errors.push(error);
let telegram: FakeTelegram;
let bot: Bot;
let proposals: ProposalMessages;

const newMessages = () =>
  new ProposalMessages({
    client,
    links,
    clock,
    api: () => bot.api,
    record: new ChannelRecord({ client, channel: 'telegram', onError }),
    onError,
  });

const sentTo = (chatId: number, from: number) =>
  telegram.sent.slice(from).filter((message) => message.chatId === chatId);

/** Does something and gives the messages the bot sends to it, as many as asked for. */
async function gets(send: () => void, count = 1, chatId = SOCKS) {
  const before = telegram.sent.length;
  send();
  await vi.waitFor(() => expect(sentTo(chatId, before)).toHaveLength(count), 3_000);
  return sentTo(chatId, before) as [(typeof telegram.sent)[number]];
}
const say = (text: string, options: SaidOptions = {}) =>
  telegram.say(SOCKS, text, 'en', 'private', options);
const forward = (text: string) => say(text, { forwarded: true });
/** Long enough for what the bot would say wrongly to arrive. */
const quietly = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS * 3));

/** Presses the button with this label under a message and waits until the press is answered. */
async function press(messageId: number, label: string) {
  const shown =
    telegram.edits.findLast((edit) => edit.messageId === messageId) ??
    telegram.sent.find((sent) => sent.messageId === messageId);
  const button = shown?.buttons.find(({ text }) => text.includes(label));
  if (button === undefined) throw new Error(`No button ${label}`);
  const id = telegram.press(SOCKS, messageId, button.data);
  await vi.waitFor(() => expect(telegram.answers.some((one) => one.id === id)).toBe(true), 3_000);
  return telegram.answers.find((one) => one.id === id);
}

beforeAll(async () => {
  telegram = await FakeTelegram.start();
  proposals = newMessages();
  bot = createBot({
    token: '123:commands',
    apiRoot: telegram.apiRoot,
    client,
    links,
    clock,
    proposals,
    forwardsSettleMs: SETTLE_MS,
    onError,
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
});

beforeEach(() => {
  // Text forwarded in the test before is too old for this one.
  now = new Date(now.getTime() + 60 * 60_000);
  Object.assign(farm, { asked: [], answered: [], recorded: [], since: [], news: [] });
  farm.respond = () => saying('Mia is free.');
  errors.length = 0;
});

describe('a command in a private chat', () => {
  it('gets a question with the recommended answer first and green', async () => {
    const asks = question();
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put 20 handles into Night'));
    expect(farm.asked).toEqual([{ question: 'put 20 handles into Night', takesProposals: true }]);
    expect(message.text).toBe('Is it for the order "Holiday wands"?');
    expect(message.replyTo).not.toBeNull();
    expect(message.silent).toBe(false);
    expect(message.rows).toEqual([
      [
        { text: '✅ For the order', data: `pb:do:${asks.id}:0:0`, style: 'success' },
        { text: 'Outside orders', data: `pb:do:${asks.id}:0:1` },
      ],
      [{ text: 'Something else', data: `pb:do:${asks.id}:0:2` }],
    ]);
    expect(farm.recorded).toMatchObject([
      { address: String(SOCKS), ref: String(message.messageId), proposalId: asks.id },
    ]);
  });

  it('shows the next state in the same message at a press', async () => {
    const asks = question();
    const done = card(card(asks), {
      state: 'done',
      text: 'Added 20 handles to Night.',
      rows: [[{ choice: 'undo', label: 'Remove from the queue', recommended: false, tone: null }]],
    });
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put 20 handles into Night'));
    farm.take = () => card(asks);
    await press(message.messageId, 'For the order');
    expect(telegram.edits.at(-1)).toMatchObject({
      messageId: message.messageId,
      text: 'Add 20 handles to Night.',
      rows: [[{ text: '✅ Add', style: 'success' }]],
    });
    farm.take = () => done;
    await press(message.messageId, 'Add');
    expect(telegram.edits.at(-1)).toMatchObject({
      messageId: message.messageId,
      text: 'Added 20 handles to Night.',
      buttons: [{ text: 'Remove from the queue' }],
    });
    expect(farm.answered).toEqual([
      { id: asks.id, body: { revision: 0, choice: '0' } },
      { id: asks.id, body: { revision: 1, choice: '0' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('leaves the message alone while it runs, and answers other messages meanwhile', async () => {
    const asks = card(question());
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put 20 handles into Night'));
    const { promise, resolve } = Promise.withResolvers<object>();
    farm.take = () => promise;
    const edits = telegram.edits.length;
    const pressed = press(message.messageId, 'Add');
    await vi.waitFor(() => expect(farm.answered).toHaveLength(1));
    farm.respond = () => saying('Mia is free.');
    expect((await gets(() => say('what is free now?')))[0].text).toBe('Mia is free.');
    resolve(card(asks, { state: 'running', rows: [] }));
    await pressed;
    expect(telegram.edits).toHaveLength(edits);
  });

  it('says over the button why a press does nothing', async () => {
    farm.respond = () => proposing(card(question()));
    const [message] = await gets(() => say('put 20 handles into Night'));
    farm.take = () => Response.json({ code: 'missing_permission', error: '' }, { status: 403 });
    expect(await press(message.messageId, 'Add')).toMatchObject({
      text: 'Your account cannot give commands.',
      alert: true,
    });
    farm.take = () => Response.json({ code: 'proposal_not_found', error: '' }, { status: 404 });
    expect(await press(message.messageId, 'Add')).toMatchObject({
      text: 'The farm no longer has this. Write it once more.',
      alert: true,
    });
    farm.take = () => Response.json({}, { status: 500 });
    expect(await press(message.messageId, 'Add')).toMatchObject({
      text: 'Plastic Barrel did not answer. Try again later.',
      alert: true,
    });
  });

  it('says what the farm says beside a card, and when there is none', async () => {
    farm.respond = () => ({ ...proposing(question()), answer: 'I took only the first thing.' });
    const [text] = await gets(() => say('pause Tiger and Luna too'), 2);
    expect(text.text).toBe('I took only the first thing.');
    farm.respond = () => answer({ outcome: 'proposed', answer: 'Orders, then New order.' });
    expect((await gets(() => say('add an order')))[0].text).toBe('Orders, then New order.');
  });
});

describe('a typed answer', () => {
  /** The bot asked, and the person pressed Something else. */
  async function awaiting() {
    const asks = question();
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put handles into Night'));
    const words = card(asks, { state: 'asking', text: 'Write how many.', awaits: 'number' });
    farm.take = () => words;
    await press(message.messageId, 'Something else');
    farm.asked = [];
    farm.answered = [];
    return { message, words };
  }

  it('is the next message after Something else, and only that one', async () => {
    const { message, words } = await awaiting();
    farm.take = () => card(words);
    const [next] = await gets(() => say('40'));
    expect(farm.answered).toEqual([{ id: words.id, body: { text: '40' } }]);
    expect(next).toMatchObject({ text: 'Add 20 handles to Night.', buttons: [{ text: '✅ Add' }] });
    // The question above is answered, so its buttons go.
    expect(telegram.edits.at(-1)).toMatchObject({ messageId: message.messageId, buttons: [] });
    expect((await gets(() => say('40')))[0].text).toMatch(/^I send notifications/);
    expect(farm.answered).toHaveLength(1);
    expect(farm.asked).toEqual([]);
  });

  it('is a reply to the question', async () => {
    const asks = question();
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put handles into Night'));
    farm.take = () => card(asks);
    await gets(() => say('outside orders please', { replyTo: message.messageId }));
    expect(farm.answered).toEqual([{ id: asks.id, body: { text: 'outside orders please' } }]);
    expect(farm.asked).toHaveLength(1);
  });

  it('is a new message when nothing asks for it', async () => {
    const asks = question();
    farm.respond = () => proposing(asks);
    const [message] = await gets(() => say('put handles into Night'));
    farm.respond = () => saying('Mia is free.');
    await gets(() => say('what is free now?'));
    expect(farm.answered).toEqual([]);
    // A card has a button and takes no words: the farm gives it back as it was.
    farm.take = () => ({ ...asks, taken: false });
    expect(
      (await gets(() => say('what is free then?', { replyTo: message.messageId })))[0].text,
    ).toBe('Mia is free.');
    expect(farm.asked.at(-1)).toMatchObject({ question: 'what is free then?' });
  });

  it('is a new message for a card from before a restart too', async () => {
    const waits = card(question());
    farm.respond = () => proposing(waits);
    const [message] = await gets(() => say('pause Tiger please'));
    const started = newMessages();
    const address = String(SOCKS);
    started.restore([{ address, ref: String(message.messageId), proposalId: waits.id }]);
    farm.take = () => ({ ...waits, taken: false });
    const chat = await links.get(address);
    if (chat === null) throw new Error('not linked');
    const sent = telegram.sent.length;
    expect(await started.typed(chat, waits.id, 'what is free now?', 1)).toBe(false);
    expect(telegram.sent).toHaveLength(sent);
  });

  it('is a new message when the question is out of date, which then says so', async () => {
    const { message, words } = await awaiting();
    farm.take = () => ({
      ...words,
      taken: false,
      state: 'expired',
      text: 'Out of date.',
      rows: [],
      awaits: null,
    });
    farm.respond = () => saying('Mia is free.');
    expect((await gets(() => say('what is free now?')))[0].text).toBe('Mia is free.');
    expect(telegram.edits.at(-1)).toMatchObject({
      messageId: message.messageId,
      text: 'Out of date.',
    });
  });
});

describe('a forwarded text', () => {
  const WANTS = 'Hi! Could we get 20 more handles by Friday?';
  const taken = () => farm.asked.map(({ question: said, forwarded }) => ({ said, forwarded }));

  it('goes with the words written after it, several in a row as one', async () => {
    farm.respond = ({ onlyForwarded }) =>
      onlyForwarded === true ? new Promise(() => {}) : proposing(question());
    await gets(() => {
      forward(WANTS);
      forward('And two feather clips.');
      say('put what they ask for into Night');
    });
    expect(farm.asked.filter((one) => one.onlyForwarded !== true)).toEqual([
      {
        question: 'put what they ask for into Night',
        forwarded: `${WANTS}\n\nAnd two feather clips.`,
        takesProposals: true,
      },
    ]);
    await quietly();
    expect(errors).toEqual([]);
  });

  it('goes with the words sent just before it, which are read once more with it', async () => {
    farm.respond = ({ forwarded }) =>
      forwarded === undefined ? new Promise(() => {}) : proposing(question());
    const [message] = await gets(() => {
      say('put this into Night');
      forward(WANTS);
    });
    expect(message.text).toBe('Is it for the order "Holiday wands"?');
    expect(taken().at(-1)).toEqual({ said: 'put this into Night', forwarded: WANTS });
    await quietly();
    expect(errors).toEqual([]);
  });

  it('does not lose the words before it when others follow at once', async () => {
    farm.respond = ({ question: said, forwarded }) =>
      said === 'pause Tiger please' || forwarded !== undefined
        ? proposing(question())
        : new Promise(() => {});
    await gets(() => {
      say('put this into Night');
      forward(WANTS);
      say('pause Tiger please');
    }, 2);
    expect(taken()).toContainEqual({ said: 'put this into Night', forwarded: WANTS });
  });

  it('is asked for when it is missing, and the words before it count then', async () => {
    farm.respond = ({ forwarded }) =>
      forwarded === undefined
        ? answer({ outcome: 'proposed', answer: 'Forward it to me here.', needsForwarded: true })
        : proposing(question());
    expect((await gets(() => say('put this into Night')))[0].text).toBe('Forward it to me here.');
    now = new Date(now.getTime() + 9 * 60_000);
    await gets(() => forward(WANTS));
    expect(taken()).toEqual([
      { said: 'put this into Night', forwarded: undefined },
      { said: 'put this into Night', forwarded: WANTS },
    ]);
  });

  it('belongs to nothing after ten minutes', async () => {
    farm.respond = () =>
      answer({ outcome: 'proposed', answer: 'Forward it to me here.', needsForwarded: true });
    await gets(() => say('put this into Night'));
    now = new Date(now.getTime() + 11 * 60_000);
    farm.respond = () => saying('Mia is free.');
    await gets(() => forward(WANTS));
    expect(farm.asked.at(-1)).toEqual({ question: WANTS, onlyForwarded: true });
    now = new Date(now.getTime() + 11 * 60_000);
    await gets(() => say('put this into Night'));
    expect(taken().at(-1)).toEqual({ said: 'put this into Night', forwarded: undefined });
  });

  it('does not run a finished command once more', async () => {
    farm.respond = () => proposing(question());
    await gets(() => say('pause Tiger please'));
    farm.respond = () => saying('Mia is free.');
    await gets(() => forward(WANTS));
    expect(farm.asked.at(-1)).toEqual({ question: WANTS, onlyForwarded: true });
  });

  it('is what the person replies to or quotes, however old', async () => {
    farm.respond = () => proposing(question());
    await gets(() => say('put this into Night', { replyTo: 9_001, repliedText: WANTS }));
    await gets(() =>
      say('put this into Night', { replyTo: 9_001, repliedText: WANTS, quote: '20 more handles' }),
    );
    expect(taken().map(({ forwarded }) => forwarded)).toEqual([WANTS, '20 more handles']);
  });

  it('is never the text of the bot itself, which the person replies to', async () => {
    farm.respond = () => saying('Mia is free.');
    await gets(() => say('and what about Luna?', { replyTo: 9_002, quote: 'Mia is free.' }));
    expect(taken()).toEqual([{ said: 'and what about Luna?', forwarded: undefined }]);
  });

  it('is forgotten once the farm refuses it for a password in it', async () => {
    farm.respond = ({ onlyForwarded }) =>
      onlyForwarded === true ? new Promise(() => {}) : answer({ outcome: 'secret' });
    await gets(() => {
      forward('here is my link with a password');
      say('put this into Night');
    });
    farm.respond = () => saying('Mia is free.');
    await gets(() => say('what is free now?'));
    expect(taken().at(-1)).toEqual({ said: 'what is free now?', forwarded: undefined });
  });

  it('is cut at 4,000 characters, and alone at what a question takes', async () => {
    farm.respond = () => saying('Mia is free.');
    await gets(() => forward(`feathers ${'purr '.repeat(790)}`));
    expect(String(farm.asked[0]?.question)).toHaveLength(1_000);
    forward(`feathers ${'purr '.repeat(790)}`);
    await gets(() => say('put this into Night'));
    expect(String(farm.asked.at(-1)?.forwarded)).toHaveLength(4_000);
  });

  it('is no command to the bot, however it starts', async () => {
    farm.respond = () => saying('Mia is free.');
    expect((await gets(() => forward('/status please')))[0].text).toMatch(/^I send notifications/);
    expect(farm.asked).toEqual([]);
  });

  it('comes with a forwarded photo as well', async () => {
    farm.respond = ({ onlyForwarded }) =>
      onlyForwarded === true ? new Promise(() => {}) : proposing(question());
    await gets(() => {
      telegram.sendMedia(SOCKS, 'photo', { caption: WANTS, forwarded: true });
      say('put this into Night');
    });
    expect(taken().at(-1)).toEqual({ said: 'put this into Night', forwarded: WANTS });
  });
});

describe('a chat that takes no commands', () => {
  it('is a group, which gets one line', async () => {
    farm.respond = () =>
      answer({ outcome: 'proposed', answer: 'I take commands only in a private chat.' });
    const [line] = await gets(
      () => telegram.say(GROUP, '/ask pause Tiger', 'en', 'group', { fromId: SOCKS }),
      1,
      GROUP,
    );
    expect(line).toMatchObject({ text: 'I take commands only in a private chat.', buttons: [] });
  });

  it('is one that is not linked, whatever is forwarded to it', async () => {
    const help = await gets(
      () => telegram.say(STRANGER, 'Hi, 20 handles', 'en', 'private', { forwarded: true }),
      1,
      STRANGER,
    );
    expect(help[0].text).toMatch(/\/link/);
    expect(farm.asked).toEqual([]);
  });
});

describe('what changes by itself', () => {
  const news = (view: Proposal, over: object = {}) => ({
    ...view,
    address: String(SOCKS),
    at: now.toISOString(),
    ...over,
  });
  const late = (of: Proposal) =>
    card(of, {
      state: 'done',
      text: 'Tiger is paused.',
      rows: [[{ choice: 'undo', label: 'Resume', recommended: false, tone: null }]],
    });

  it('is edited into the message that shows it, once', async () => {
    const waits = card(question());
    farm.respond = () => proposing(waits);
    const [message] = await gets(() => say('pause Tiger please'));
    farm.news = [news(late(waits))];
    await proposals.poll();
    const edits = telegram.edits.length;
    expect(telegram.edits.at(-1)).toMatchObject({
      messageId: message.messageId,
      text: 'Tiger is paused.',
      buttons: [{ text: 'Resume' }],
    });
    await proposals.poll();
    expect(telegram.edits).toHaveLength(edits);
    // The next look asks only for what is newer.
    expect(farm.since.at(-1)).toBe(now.toISOString());
  });

  it('is a message of its own when none shows it', async () => {
    const reminder = card(question(), { text: 'Tiger still waits. Continue or cancel?' });
    farm.news = [news(reminder)];
    const [message] = await gets(() => void proposals.poll());
    expect(message.text).toBe('Tiger still waits. Continue or cancel?');
    expect(farm.recorded.at(-1)).toMatchObject({ proposalId: reminder.id });
  });

  it('finds its message after the bot started again', async () => {
    const waits = card(question());
    farm.respond = () => proposing(waits);
    const [message] = await gets(() => say('pause Tiger please'));
    const started = newMessages();
    started.restore([
      { address: String(SOCKS), ref: String(message.messageId), proposalId: waits.id },
      { address: String(SOCKS), ref: '1', proposalId: null },
    ]);
    farm.news = [news(late(waits))];
    await started.poll();
    expect(telegram.edits.at(-1)).toMatchObject({
      messageId: message.messageId,
      text: 'Tiger is paused.',
    });
    // A day back is as long as anything can still change.
    expect(farm.since.at(-1)).toBe(new Date(now.getTime() - 24 * 3_600_000).toISOString());
  });

  it('is tried again when Telegram does not take it', async () => {
    farm.news = [news(card(question(), { text: 'Tiger still waits.' }))];
    telegram.blocked.add(SOCKS);
    const before = telegram.sent.length;
    await proposals.poll();
    telegram.blocked.delete(SOCKS);
    farm.news = [];
    await proposals.poll();
    expect(sentTo(SOCKS, before).map(({ text }) => text)).toEqual(['Tiger still waits.']);
    expect(errors).toHaveLength(1);
  });

  it('goes to no chat that is not linked any more', async () => {
    farm.news = [news(card(question()), { address: String(STRANGER) })];
    const before = telegram.sent.length;
    await proposals.poll();
    expect(telegram.sent).toHaveLength(before);
  });
});
