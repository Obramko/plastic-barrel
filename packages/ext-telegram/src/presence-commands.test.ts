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
let tigerId = '';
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
    payload: {
      channel: 'telegram',
      address: String(chatId),
      code: code.json().code,
      chatKind,
      // The bot records whose a private chat is, as Telegram's user id.
      ...(chatKind === 'private' ? { actor: String(chatId) } : {}),
    },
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
  tigerId = (await t.createUser('tiger', 'roar-roar', ['operator'])).id;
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
  it('/leaving now says you leave now, /leaving 18:00 at that time', async () => {
    const now = await say(SOCKS, '/leaving now');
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

  it('/break 14:00 says you are on a break, away from now until then', async () => {
    const { answer, change } = await say(SOCKS, '/break 14:00');
    expect(answer).toBe('Noted: you are on a break until 14:00.');
    expect(change).toMatchObject({ kind: 'not_coming', from: t.clock.now(), to: iso('26T13:00') });
  });

  it('/free 14:00 says you have time until then, and /busy ends it now (scheduler spec 17.4)', async () => {
    const free = await say(SOCKS, '/free 14:00');
    expect(free.answer).toBe('Noted: you have time until 14:00.');
    expect(free.change).toMatchObject({ kind: 'free', from: t.clock.now(), to: iso('26T13:00') });
    const busy = await say(SOCKS, '/busy');
    expect(busy.answer).toBe('Noted: you are busy.');
    expect(busy.change).toMatchObject({ kind: 'busy', at: t.clock.now() });
    expect((await say(SOCKS, '/busy 14:00')).change).toBeUndefined();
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
      ['/staying 25:00', 'Say how long you stay: /staying 23:00.'],
      ['/break soon', 'Say when your break ends: /break 14:00.'],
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
    expect((await say(GINGER, '/break 14:00')).answer).toBe('Прийнято: у вас перерва до 14:00.');
  });
});

/** The question the bot sent for a message, once it did. */
async function question(chatId: number, text: string) {
  const before = telegram.sent.length;
  telegram.say(chatId, text);
  for (let i = 0; i < 300; i++) {
    const message = telegram.sent.slice(before).find((m) => m.chatId === chatId);
    if (message !== undefined) return message;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No question for "${text}"`);
}

/** Presses the button with this label and answers what the message became. */
async function choose(
  chatId: number,
  message: { messageId: number; buttons: { text: string; data: string }[] },
  label: string,
) {
  const button = message.buttons.find((candidate) => candidate.text === label);
  if (button === undefined) throw new Error(`No button "${label}"`);
  const before = telegram.edits.length;
  telegram.press(chatId, message.messageId, button.data);
  for (let i = 0; i < 300; i++) {
    const edit = telegram.edits.slice(before).find((e) => e.messageId === message.messageId);
    if (edit !== undefined) return edit;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No answer to "${label}"`);
}

const labels = (message: { buttons: { text: string }[] }) => message.buttons.map((b) => b.text);

/** The ids of the changes so far, and later the changes written since. */
async function changesSince(locationId = farmId) {
  const before = new Set((await changesAt(locationId)).map((change) => change.id));
  return async () => (await changesAt(locationId)).filter((change) => !before.has(change.id));
}

describe('presence commands without their time ask for it', () => {
  // The clock stands at 04:00 in Paris, the farm's zone.
  it('/leaving asks when, and a button writes the change', async () => {
    const asked = await question(SOCKS, '/leaving');
    expect(asked.text).toBe('When do you leave?');
    expect(labels(asked)).toEqual(['Now', 'In 30 minutes', 'In an hour', 'Other time…']);
    const written = await changesSince();
    const done = await choose(SOCKS, asked, 'In an hour');
    expect(done.text).toBe('Noted: you leave at 05:00.');
    expect(done.buttons).toEqual([]);
    expect(await written()).toMatchObject([{ kind: 'leave_at', at: iso('26T04:00') }]);
  });

  it('/staying offers more hours and "Other time…", after which the next message is the time', async () => {
    const asked = await question(SOCKS, '/staying');
    expect(labels(asked)).toEqual([
      'One more hour',
      'Two more hours',
      'Until 23:00',
      'Other time…',
    ]);
    const prompt = await choose(SOCKS, asked, 'Other time…');
    expect(prompt.text).toBe('Write until when you stay, for example 23:00.');
    expect(await ask(SOCKS, 'soon')).toBe('Write until when you stay, for example 23:00.');
    const { answer, change } = await say(SOCKS, '22:00');
    expect(answer).toBe('Noted: you stay until 22:00.');
    expect(change).toMatchObject({ kind: 'stay_until', until: iso('26T21:00') });
    // Answered: the next text gets the help text again.
    expect(await ask(SOCKS, '21:00')).toMatch(/\/link/);
  });

  it('/break offers half an hour, an hour and "Other time…"', async () => {
    const asked = await question(SOCKS, '/break');
    expect(asked.text).toBe('Until when is your break?');
    expect(labels(asked)).toEqual(['For 30 minutes', 'For an hour', 'Other time…']);
    const written = await changesSince();
    const done = await choose(SOCKS, asked, 'For an hour');
    expect(done.text).toBe('Noted: you are on a break until 05:00.');
    expect(await written()).toMatchObject([
      { kind: 'not_coming', from: t.clock.now(), to: iso('26T04:00') },
    ]);
    const again = await question(SOCKS, '/break');
    const prompt = await choose(SOCKS, again, 'Other time…');
    expect(prompt.text).toBe('Write when your break ends, for example 14:00.');
  });

  it('/free offers an hour, two hours and "Other time…"', async () => {
    const asked = await question(SOCKS, '/free');
    expect(asked.text).toBe('Until when do you have time?');
    expect(labels(asked)).toEqual(['For an hour', 'For two hours', 'Other time…']);
    const written = await changesSince();
    const done = await choose(SOCKS, asked, 'For two hours');
    expect(done.text).toBe('Noted: you have time until 06:00.');
    expect(await written()).toMatchObject([
      { kind: 'free', from: t.clock.now(), to: iso('26T05:00') },
    ]);
  });

  it('/skip offers the parts of today and tomorrow', async () => {
    const asked = await question(SOCKS, '/skip');
    expect(labels(asked)).toEqual([
      'Today',
      'This afternoon',
      'Tomorrow',
      'Tomorrow morning',
      'Tomorrow afternoon',
    ]);
    const written = await changesSince();
    await choose(SOCKS, asked, 'Tomorrow morning');
    expect(await written()).toMatchObject([
      { kind: 'not_coming', from: iso('26T23:00'), to: iso('27T11:00') },
    ]);
  });

  it('/coming asks the day, then offers the person’s hours from their schedule', async () => {
    // Tiger works Tuesdays 10:00-18:00 at the farm; tomorrow is Tuesday.
    await t.schedules.setPersonSchedule(
      tigerId,
      farmId,
      [{ day: 2, from: '10:00', to: '18:00' }],
      t.clock.now(),
    );
    const asked = await question(TIGER, '/coming');
    expect(asked.text).toBe('Which day do you come?');
    expect(labels(asked)).toEqual(['Today', 'Tomorrow']);
    const hours = await choose(TIGER, asked, 'Tomorrow');
    expect(hours.text).toBe('At what time?');
    expect(labels(hours)).toEqual(['As usual, 10:00–18:00', 'Other time…']);
    const written = await changesSince();
    const done = await choose(
      TIGER,
      { ...hours, messageId: asked.messageId },
      'As usual, 10:00–18:00',
    );
    expect(done.text).toMatch(/^Noted: you are coming from 27 Oct, 10:00 to 27 Oct, 18:00\./);
    expect(await written()).toMatchObject([
      { kind: 'coming', from: iso('27T09:00'), to: iso('27T17:00') },
    ]);
  });

  it('a button of an older question is refused', async () => {
    const old = await question(SOCKS, '/leaving');
    await question(SOCKS, '/skip');
    const before = telegram.answers.length;
    telegram.press(SOCKS, old.messageId, old.buttons[0]?.data ?? '');
    for (let i = 0; i < 300 && telegram.answers.length === before; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(telegram.answers.at(-1)).toMatchObject({
      text: 'This question has expired. Send the command again.',
      alert: true,
    });
  });

  it('asks in the language of the chat and takes Ukrainian words when typed', async () => {
    const asked = await question(GINGER, '/staying');
    expect(asked.text).toBe('До котрої ви лишаєтеся?');
    expect(labels(asked)).toContain('Інший час…');
    const { change } = await say(GINGER, '/coming завтра 10:00-20:00');
    expect(change).toMatchObject({ kind: 'coming', from: iso('27T09:00'), to: iso('27T19:00') });
  });
});

describe('presence commands with several locations', () => {
  it('the location name is the last word, in any case', async () => {
    homeId = (await t.locations.create({ name: 'Home', timeZone: 'Asia/Tokyo' })).id;
    const { answer, change } = await say(SOCKS, '/leaving now home', homeId);
    expect(answer).toBe('Noted: you are leaving now (Home).');
    expect(change).toMatchObject({ kind: 'leave_at', locationId: homeId });

    const farm = await say(SOCKS, '/staying 23:00 Farm');
    expect(farm.answer).toBe('Noted: you stay until 23:00 (Farm).');
    expect(farm.change).toMatchObject({ locationId: farmId });
  });

  it('/busy takes the location as its only word, and asks for it without one', async () => {
    const { answer, change } = await say(SOCKS, '/busy home', homeId);
    expect(answer).toBe('Noted: you are busy (Home).');
    expect(change).toMatchObject({ kind: 'busy', locationId: homeId });
    const asked = await question(SOCKS, '/busy');
    expect(asked.text).toBe('Which location?');
    const written = await changesSince(homeId);
    expect((await choose(SOCKS, asked, 'Home')).text).toBe('Noted: you are busy (Home).');
    expect(await written()).toMatchObject([{ kind: 'busy', locationId: homeId }]);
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
    expect(await ask(SOCKS, '/staying soon Home')).toBe(
      'Say how long you stay: /staying 23:00. With several locations, end with the location name.',
    );
    expect(errors).toEqual([]);
  });
});
