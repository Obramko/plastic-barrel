import { DispatcherMessages } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';
import { visitOutbox } from './reminders.ts';

const DINA = 501;

let feed: object[] = [];
function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}
const client = createPlasticBarrelClient('http://farm.test', {
  fetch: async (input: Request | string | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/api/channel-links/dispatcher-messages') return json(feed);
    return new Response(null, { status: 404 });
  },
});

function group(printers: object[], done = false) {
  return {
    channel: 'telegram',
    address: String(DINA),
    language: 'en',
    timeZone: 'UTC',
    key: 'clear-1',
    location: { id: 'farm', name: 'Cat house' },
    severalLocations: false,
    clearedAt: '2026-11-25T21:38:00.000Z',
    clearedBy: ['bob'],
    schedulerOff: false,
    printers,
    done,
  };
}

let telegram: FakeTelegram;
let bot: Bot;

beforeAll(async () => {
  telegram = await FakeTelegram.start();
  bot = new Bot('123:cat', {
    client: { apiRoot: telegram.apiRoot },
    botInfo: { id: 1, is_bot: true, first_name: 'Cat bot', username: 'cat_bot' } as never,
  });
});

afterAll(async () => {
  await telegram?.stop();
});

describe('free printers in Telegram (notifications design 8)', () => {
  it('tells Dina without a sound, and edits the message as Socks starts', async () => {
    const messages = new DispatcherMessages({
      client,
      channel: 'telegram',
      ...visitOutbox(bot.api),
    });
    feed = [
      group([
        { id: 'mittens', name: 'Mittens', state: 'free', reason: { kind: 'manual' } },
        { id: 'socks', name: 'Socks', state: 'free', reason: null },
      ]),
    ];
    await messages.poll();
    expect(telegram.sent).toMatchObject([
      {
        chatId: DINA,
        silent: true,
        text: 'Free and waiting for a print: Mittens, Socks. Cleared by bob at 21:38\nMittens: in Manual',
      },
    ]);
    feed = [
      group([
        { id: 'mittens', name: 'Mittens', state: 'free', reason: { kind: 'manual' } },
        { id: 'socks', name: 'Socks', state: 'started', reason: null },
      ]),
    ];
    await messages.poll();
    expect(telegram.edits.map((edit) => edit.text)).toEqual([
      'Free and waiting for a print: Mittens. Cleared by bob at 21:38\nMittens: in Manual\nStarted since: Socks',
    ]);
  });
});
