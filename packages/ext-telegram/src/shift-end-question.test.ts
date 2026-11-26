import {
  type ReminderButton,
  ShiftEndQuestionMessages,
  shiftEndButtonData,
  shiftEndView as viewOf,
} from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

const FARM = '33333333-3333-4333-8333-333333333333';
const ANN = 911;
/** A private chat linked in Ukrainian, and a group of the farm, whose Telegram apps are in English. */
const PURR = 912;
const CATIO = -913;
/** Friday 6 November 2026, in UTC as the farm's zone. */
const at = (hhmm: string) => `2026-11-06T${hhmm}:00.000Z`;

function question(extra: object = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    kind: 'shift_end',
    location: { id: FARM, name: 'Cat house' },
    severalLocations: false,
    timeZone: 'UTC',
    earliestEnd: at('18:00'),
    latestEnd: at('23:00'),
    choices: ['18:00', '18:40', '19:20', '19:50', '22:40'].map((hhmm) => ({
      until: at(hhmm),
      printers: hhmm === '18:40' ? [{ id: 'mittens', name: 'Mittens' }] : [],
    })),
    waitsUntil: at('15:15'),
    waiting: [{ id: 'mittens', name: 'Mittens' }],
    askedAt: at('15:00'),
    asks: 1,
    answer: null,
    answeredAt: null,
    answeredVia: null,
    answeredUntil: null,
    outcome: null,
    ...extra,
  };
}

/** The farm as the bot reads it, and the answers it was sent. */
const farm = {
  feed: [] as object[],
  answers: [] as Array<{ address: string; body: Record<string, unknown> }>,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A linked chat as the core lists it, in Ukrainian. */
function linked(address: number, chatKind: 'private' | 'group') {
  return {
    address: String(address),
    userId: '55555555-5555-4555-8555-555555555555',
    username: 'purr',
    permissions: ['presence.edit'],
    locale: 'en',
    chatKind,
    notify: true,
    actor: chatKind === 'private' ? String(address) : null,
    title: null,
    language: 'uk',
    timeZone: 'UTC',
    groupS: 0,
    closedMessages: 'leave',
  };
}

async function fakeApi(input: Request | string | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : new Request(input, init);
  const { pathname } = new URL(request.url);
  if (pathname === '/api/channel-links') {
    return json([linked(PURR, 'private'), linked(CATIO, 'group')]);
  }
  if (pathname === '/api/settings') return json({ farm: { notificationGroupS: 0 } });
  if (pathname === '/api/channel-links/shift-end-questions') return json(farm.feed);
  const answer = /^\/api\/channel-links\/telegram\/([^/]+)\/shift-end$/.exec(pathname);
  if (answer !== null && request.method === 'POST') {
    farm.answers.push({
      address: answer[1] as string,
      body: (await request.json()) as Record<string, unknown>,
    });
    return new Response(null, { status: 204 });
  }
  return json({ error: 'Not found', code: 'not_found' }, 404);
}

const client = createPlasticBarrelClient('http://farm.test', { fetch: fakeApi });
const labels = (rows: ReminderButton[][]) => rows.map((row) => row.map((button) => button.text));

beforeEach(() => {
  farm.feed = [];
  farm.answers = [];
});

describe('the question until when in a chat (shift-end spec 6 to 8)', () => {
  it('offers the five times and three more answers, and says who waits', () => {
    const view = viewOf(question() as never, 'uk');
    expect(view.text).toBe(
      'До котрої ви сьогодні залишаєтеся?\nНа вашу відповідь до 15:15 чекають: Mittens.',
    );
    expect(labels(view.buttons)).toEqual([
      ['18:00', '18:40', '19:20'],
      ['19:50', '22:40'],
      ['Інший час'],
      ['Ще не знаю', 'Не питати сьогодні'],
    ]);
    expect(view.buttons[0]?.[2]?.data).toBe(shiftEndButtonData(FARM, 't', new Date(at('19:20'))));
  });

  it('asks a person off their presence whether they are at the farm, with Leaving now', () => {
    const offShift = (language: 'en' | 'uk', extra: object = {}) =>
      viewOf(
        question({
          kind: 'off_shift',
          earliestEnd: at('19:40'),
          latestEnd: at('00:00'),
          choices: ['20:40', '21:40', '22:00'].map((hhmm) => ({ until: at(hhmm), printers: [] })),
          waitsUntil: null,
          waiting: [],
          askedAt: at('19:40'),
          ...extra,
        }) as never,
        language,
      );
    expect(offShift('en').text).toBe('Are you at the farm? Until when?');
    expect(labels(offShift('en').buttons)).toEqual([
      ['20:40', '21:40', '22:00'],
      ['Other time'],
      ['Don’t know yet', 'Leaving now'],
    ]);
    expect(offShift('uk').text).toBe('Ви на фермі? До котрої?');
    expect(labels(offShift('uk').buttons).at(-1)).toEqual(['Ще не знаю', 'Йду з ферми']);
    expect(offShift('uk', { severalLocations: true }).text).toBe(
      'Ви на фермі (Cat house)? До котрої?',
    );
    const left = { answer: 'stop_today', answeredAt: at('19:42') };
    expect(offShift('en', left)).toEqual({
      text: 'Are you at the farm? Until when?\nNoted: you are leaving.',
      buttons: [],
    });
    expect(offShift('uk', left).text).toBe('Ви на фермі? До котрої?\nЗаписано: ви йдете.');
  });

  it('says it is noted once answered, and what was planned once nobody answered', () => {
    const noted = viewOf(
      question({ answer: 'time', answeredAt: at('15:05'), answeredUntil: at('19:20') }) as never,
      'en',
    );
    expect(noted).toEqual({
      text: 'Until when are you staying today?\nUntil 19:20, noted.',
      buttons: [],
    });
    const outcome = viewOf(
      question({
        outcome: {
          at: at('15:15'),
          plannedFor: at('18:00'),
          started: false,
          printers: [
            {
              printerId: 'mittens',
              printerName: 'Mittens',
              plateName: 'Cat wand handle ×6',
              endsAt: at('17:40'),
            },
            { printerId: 'socks', printerName: 'Socks', plateName: null, endsAt: null },
          ],
        },
      }) as never,
      'en',
    );
    expect(outcome.text).toBe(
      'Until when are you staying today?\nNo answer by 15:15. Planned for an end at 18:00: Mittens prints Cat wand handle ×6 until 17:40, Socks waits.',
    );
    expect(outcome.buttons).toEqual([]);
  });

  it('sends a question once per ask, edits it as it changes, and skips what was there before a restart', async () => {
    const sends: string[] = [];
    const edits: Array<{ id: number; text: string; buttons: number }> = [];
    const recorded: string[] = [];
    const messages = new ShiftEndQuestionMessages({
      client,
      channel: 'telegram',
      record: {
        sent: (address, id, about) =>
          recorded.push(`sent ${address} ${id} ${about.shelf} ${about.printerIds?.join(',')}`),
        edited: (address, id) => recorded.push(`edited ${address} ${id}`),
      },
      send: async (_address, text) => {
        sends.push(text);
        return sends.length;
      },
      edit: async (_address, id, text, buttons) => {
        edits.push({ id, text, buttons: buttons.length });
      },
    });
    farm.feed = [
      { channel: 'telegram', address: String(ANN), language: 'en', question: question() },
    ];
    await messages.poll();
    expect(sends).toEqual([]);

    farm.feed = [
      {
        channel: 'telegram',
        address: String(ANN),
        language: 'en',
        question: question({ askedAt: at('16:00'), asks: 2, waitsUntil: at('16:15') }),
      },
    ];
    await messages.poll();
    await messages.poll();
    expect(sends).toHaveLength(1);

    farm.feed = [
      {
        channel: 'telegram',
        address: String(ANN),
        language: 'en',
        question: question({
          askedAt: at('16:00'),
          answer: 'unknown',
          answeredAt: at('16:03'),
          waitsUntil: null,
        }),
      },
    ];
    await messages.poll();
    expect(edits).toEqual([
      {
        id: 1,
        text: 'Until when are you staying today?\nNoted. I will ask again later.',
        buttons: 0,
      },
    ]);
    expect(recorded).toEqual([`sent ${ANN} 1 visit mittens`, `edited ${ANN} 1`]);
  });

  it('asks nothing in a chat with notifications off, and asks once they are on again', async () => {
    const sends: string[] = [];
    let notify = false;
    const messages = new ShiftEndQuestionMessages({
      client,
      channel: 'telegram',
      links: { get: async () => ({ notify }) },
      send: async (_address, text) => {
        sends.push(text);
        return sends.length;
      },
      edit: async () => {},
    });
    await messages.poll();
    const ask = (askedAt: string) => [
      {
        channel: 'telegram',
        address: String(ANN),
        language: 'en',
        question: question({ askedAt }),
      },
    ];
    farm.feed = ask(at('16:00'));
    await messages.poll();
    expect(sends).toEqual([]);
    notify = true;
    farm.feed = ask(at('17:00'));
    await messages.poll();
    expect(sends).toHaveLength(1);
  });
});

describe('answers from the chat', () => {
  let telegram: FakeTelegram;
  let bot: Bot;

  async function waitFor(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  beforeAll(async () => {
    telegram = await FakeTelegram.start();
    bot = createBot({
      token: '123:test',
      apiRoot: telegram.apiRoot,
      client,
      links: new LinkCache(client, 0),
      clock: { now: () => new Date(at('15:02')) },
    });
    void bot.start();
  });

  afterAll(async () => {
    await bot?.stop();
    await telegram?.stop();
  });

  it('a press of 19:20 answers for the chat with that time', async () => {
    const id = telegram.press(ANN, 1, shiftEndButtonData(FARM, 't', new Date(at('19:20'))), {
      text: 'x',
    });
    await waitFor(() => telegram.handled(id), 'the press');
    expect(farm.answers).toEqual([
      { address: String(ANN), body: { locationId: FARM, answer: 'time', until: at('19:20') } },
    ]);
  });

  it('Don’t ask today answers stop_today', async () => {
    const id = telegram.press(ANN, 1, shiftEndButtonData(FARM, 's'), { text: 'x' });
    await waitFor(() => telegram.handled(id), 'the press');
    expect(farm.answers.at(-1)?.body).toEqual({ locationId: FARM, answer: 'stop_today' });
  });

  it('Other time asks for a time and takes 20:15 as the answer', async () => {
    farm.feed = [
      { channel: 'telegram', address: String(ANN), language: 'en', question: question() },
    ];
    const id = telegram.press(ANN, 1, shiftEndButtonData(FARM, 'o'), { text: 'x' });
    await waitFor(() => telegram.handled(id), 'the press');
    await waitFor(
      () =>
        telegram.sent.some((m) => m.chatId === ANN && m.text === 'Send the time, such as 20:15.'),
      'the prompt',
    );
    telegram.say(ANN, 'soon', 'en');
    await waitFor(
      () => telegram.sent.some((m) => m.chatId === ANN && m.text.startsWith('That is not a time')),
      'the refusal',
    );
    telegram.say(ANN, '20:15', 'en');
    await waitFor(() => farm.answers.length > 0, 'the answer');
    expect(farm.answers).toEqual([
      { address: String(ANN), body: { locationId: FARM, answer: 'time', until: at('20:15') } },
    ]);
  });

  it('answers in the language of the chat’s link, not of the Telegram app', async () => {
    const id = telegram.press(PURR, 1, shiftEndButtonData(FARM, 'o'), { text: 'x' });
    await waitFor(() => telegram.handled(id), 'the press');
    const said = (text: string) => telegram.sent.some((m) => m.chatId === PURR && m.text === text);
    await waitFor(() => said('Надішліть час, наприклад 20:15.'), 'the prompt in Ukrainian');
    telegram.say(PURR, 'soon', 'en');
    await waitFor(() => said('Це не час. Надішліть його як 20:15.'), 'the refusal in Ukrainian');

    const inGroup = telegram.press(CATIO, 1, shiftEndButtonData(FARM, 'u'), {
      chatType: 'group',
      fromId: PURR,
      text: 'x',
    });
    await waitFor(() => telegram.handled(inGroup), 'the press in the group');
    expect(telegram.answers.find((answer) => answer.id === inGroup)).toEqual({
      id: inGroup,
      text: 'Це питання вже закрите.',
      alert: true,
    });
  });

  it('Other time takes an hour alone, 18, and four digits, 1800, as 18:00', async () => {
    for (const typed of ['18', '1800']) {
      farm.answers = [];
      const id = telegram.press(ANN, 1, shiftEndButtonData(FARM, 'o'), { text: 'x' });
      await waitFor(() => telegram.handled(id), 'the press');
      telegram.say(ANN, typed, 'en');
      await waitFor(() => farm.answers.length > 0, `the answer ${typed}`);
      expect(farm.answers).toEqual([
        { address: String(ANN), body: { locationId: FARM, answer: 'time', until: at('18:00') } },
      ]);
    }
  });
});
