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
const errors: unknown[] = [];
let farmId = '';
let homeId = '';
const SOCKS = 1001;
const MITTENS = 1002;
const GROUP = -1003;
const TIGER = 1004;
const GINGER = 1005;
const EPOCH = new Date('2026-10-01T00:00:00Z');

async function link(cookie: string, chatId: number, chatKind: 'private' | 'group', token: string) {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: { channel: 'telegram', address: String(chatId), code: code.json().code, chatKind },
  });
}

async function setting(cookie: string, scope: 'mine' | 'farm', payload: object) {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/settings/${scope}`,
    cookies: { pb_session: cookie },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

/** What the bot answered to a message, once it did. */
async function ask(
  chatId: number,
  text: string,
  chatType: 'private' | 'group' = 'private',
): Promise<string> {
  const before = telegram.sent.length;
  telegram.say(chatId, text, 'en', chatType);
  for (let i = 0; i < 300; i++) {
    const message = telegram.sent.slice(before).find((m) => m.chatId === chatId);
    if (message !== undefined) return message.text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No reply to "${text}"`);
}

const changesAt = async (locationId: string) => t.schedules.changes(locationId, EPOCH);

/** Sends a command and answers its text and the change it wrote, if any. */
async function say(chatId: number, text: string, locationId = farmId) {
  const before = new Set((await changesAt(locationId)).map((change) => change.id));
  const answer = await ask(chatId, text);
  const written = (await changesAt(locationId)).filter((change) => !before.has(change.id));
  expect(written.length).toBeLessThanOrEqual(1);
  return { answer, change: written[0] };
}

const iso = (time: string) => new Date(`2026-10-${time}:00Z`);

beforeAll(async () => {
  t = await createTestApp();
  farmId = (await t.locations.default()).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  await t.createUser('mittens', 'mrrp-mrrp', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('ginger', 'prrr-prrr', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  // The clock stands at Monday 2026-10-26T03:00:00Z; Paris is UTC+1 then, Tokyo UTC+9.
  await setting(admin, 'farm', { timeZone: 'Europe/Paris' });
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  const token = created.json().token as string;
  const socks = await t.login('socks', 'meow-meow');
  const tiger = await t.login('tiger', 'roar-roar');
  const ginger = await t.login('ginger', 'prrr-prrr');
  await setting(tiger, 'mine', { timeZone: 'Europe/London' });
  await setting(ginger, 'mine', { language: 'uk' });
  await link(socks, SOCKS, 'private', token);
  await link(await t.login('mittens', 'mrrp-mrrp'), MITTENS, 'private', token);
  await link(socks, GROUP, 'group', token);
  await link(tiger, TIGER, 'private', token);
  await link(ginger, GINGER, 'private', token);
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, { token });
  telegram = await FakeTelegram.start();
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 0),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('presence commands with one location', () => {
  it('/leaving says you leave now, /leaving 18:00 at that time', async () => {
    const now = await say(SOCKS, '/leaving');
    expect(now.answer).toBe('Noted: you are leaving now.');
    expect(now.change).toMatchObject({ kind: 'leave_at', at: t.clock.now(), saidByName: 'socks' });

    const later = await say(SOCKS, '/leaving 18:00');
    expect(later.answer).toBe('Noted: you leave at 18:00.');
    expect(later.change).toMatchObject({ kind: 'leave_at', at: iso('26T17:00') });
  });

  it('/staying 23:00 says you stay until then', async () => {
    const { answer, change } = await say(SOCKS, '/staying 23:00');
    expect(answer).toBe('Noted: you stay until 23:00.');
    expect(change).toMatchObject({ kind: 'stay_until', until: iso('26T22:00') });
  });

  it('/skip tomorrow, with morning or afternoon, says you do not come', async () => {
    const day = await say(SOCKS, '/skip tomorrow');
    expect(day.answer).toBe('Noted: you are not coming from 27 Oct, 00:00 to 28 Oct, 00:00.');
    expect(day.change).toMatchObject({
      kind: 'not_coming',
      userId: day.change?.saidById,
      from: iso('26T23:00'),
      to: iso('27T23:00'),
    });

    const morning = await say(SOCKS, '/skip tomorrow morning');
    expect(morning.answer).toBe('Noted: you are not coming from 27 Oct, 00:00 to 27 Oct, 12:00.');
    expect(morning.change).toMatchObject({ from: iso('26T23:00'), to: iso('27T11:00') });

    const afternoon = await say(SOCKS, '/skip tomorrow afternoon');
    expect(afternoon.change).toMatchObject({ from: iso('27T11:00'), to: iso('27T23:00') });
  });

  it('/coming tomorrow 10:00-20:00 says when you come', async () => {
    const { answer, change } = await say(SOCKS, '/coming tomorrow 10:00-20:00');
    expect(answer).toBe('Noted: you are coming from 27 Oct, 10:00 to 27 Oct, 20:00.');
    expect(change).toMatchObject({ kind: 'coming', from: iso('27T09:00'), to: iso('27T19:00') });
  });

  it('/dropby takes a range with a dash or with a space', async () => {
    const spaced = await say(SOCKS, '/dropby 20:00 22:00');
    expect(spaced.answer).toBe('Noted: you drop by from 20:00 to 22:00.');
    expect(spaced.change).toMatchObject({
      kind: 'coming',
      from: iso('26T19:00'),
      to: iso('26T21:00'),
    });

    const dashed = await say(SOCKS, '/dropby 20:00-20:45');
    expect(dashed.change).toMatchObject({ from: iso('26T19:00'), to: iso('26T19:45') });
  });

  it('answers what a command takes when it is not understood, and writes nothing', async () => {
    for (const [text, usage] of [
      ['/leaving soon', 'Say when you leave: /leaving or /leaving 18:00.'],
      ['/staying', 'Say how long you stay: /staying 23:00.'],
      ['/staying 25:00', 'Say how long you stay: /staying 23:00.'],
      ['/skip', 'Say which part of a day you skip'],
      ['/coming 10:00', 'Say when you come: /coming tomorrow 10:00-20:00.'],
      ['/dropby tomorrow', 'Say when you drop by'],
    ] as const) {
      const { answer, change } = await say(SOCKS, text);
      expect(answer).toContain(usage);
      expect(change).toBeUndefined();
    }
  });

  it('a group chat is refused', async () => {
    const before = (await changesAt(farmId)).length;
    expect(await ask(GROUP, '/leaving', 'group')).toBe(
      'Say this in your private chat with the bot: a presence change is about one person.',
    );
    expect((await changesAt(farmId)).length).toBe(before);
  });

  it('refuses a person who cannot operate printers, and a chat that is not linked', async () => {
    const before = (await changesAt(farmId)).length;
    expect(await ask(MITTENS, '/leaving')).toBe(
      'Your account cannot clear plates or confirm checks.',
    );
    expect(await ask(1999, '/leaving')).toMatch(/\/link/);
    expect((await changesAt(farmId)).length).toBe(before);
  });

  it('answers in the language of the chat', async () => {
    expect((await say(GINGER, '/staying 23:00')).answer).toBe('Прийнято: ви залишаєтеся до 23:00.');
  });
});

describe('presence commands with several locations', () => {
  it('the location name is the last word, in any case', async () => {
    homeId = (await t.locations.create({ name: 'Home', timeZone: 'Asia/Tokyo' })).id;
    const { answer, change } = await say(SOCKS, '/leaving home', homeId);
    expect(answer).toBe('Noted: you are leaving now (Home).');
    expect(change).toMatchObject({ kind: 'leave_at', locationId: homeId });

    const farm = await say(SOCKS, '/staying 23:00 Farm');
    expect(farm.answer).toBe('Noted: you stay until 23:00 (Farm).');
    expect(farm.change).toMatchObject({ locationId: farmId });
  });

  it('a time is read in the location’s zone, and echoed in the person’s', async () => {
    // Tokyo, UTC+9: 18:00 there is 09:00Z. Tiger lives on London time, UTC+0.
    const { answer, change } = await say(TIGER, '/leaving 18:00 Home', homeId);
    expect(answer).toBe('Noted: you leave at 18:00 (Home). That is at 09:00 for you.');
    expect(change).toMatchObject({ kind: 'leave_at', at: iso('26T09:00') });

    // The farm is on Paris time, UTC+1: an hour ahead of London.
    const farm = await say(TIGER, '/coming 10:00-12:00 Farm');
    expect(farm.answer).toBe(
      'Noted: you are coming from 10:00 to 12:00 (Farm). That is from 09:00 to 11:00 for you.',
    );
    expect(farm.change).toMatchObject({ from: iso('26T09:00'), to: iso('26T11:00') });

    // Socks lives on the farm's time: nothing to echo.
    expect((await say(SOCKS, '/leaving 18:00 Farm')).answer).toBe(
      'Noted: you leave at 18:00 (Farm).',
    );
  });

  it('an unknown location name is refused with the list', async () => {
    const before = (await changesAt(homeId)).length + (await changesAt(farmId)).length;
    expect(await ask(SOCKS, '/leaving 18:00 Attic')).toBe(
      'There is no location called Attic. Locations: Farm, Home.',
    );
    expect(await ask(SOCKS, '/leaving 18:00')).toBe(
      'The farm has several locations; end the command with one of them: Farm, Home.',
    );
    expect((await changesAt(homeId)).length + (await changesAt(farmId)).length).toBe(before);
  });

  it('a command that is not understood still answers what it takes', async () => {
    expect(await ask(SOCKS, '/staying Home')).toBe(
      'Say how long you stay: /staying 23:00. With several locations, end with the location name.',
    );
    expect(errors).toEqual([]);
  });
});
