import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { buttonData, GOING, NOT_GOING, VisitReminders } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { botOutbox } from './reminders.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let reminders: VisitReminders;
const errors: unknown[] = [];
const ids: Record<string, string> = {};
let farmId = '';
let homeId = '';
let socksId = '';
let sofaId = '';
const SOCKS = 951;
const GROUP = -952;
const MIN = 60_000;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer that points nowhere and waits for a check, in a place when one is given. */
async function waitingPrinter(name: string, placeId: string | null): Promise<void> {
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
    ...(placeId === null ? {} : { placement: { placeId, row: 0, column: 0 } }),
  });
  ids[name] = created.id;
  await t.printers.updateRuntime(created.id, {
    mode: 'auto',
    needsCheck: { reason: 'print_failed' },
    everConnected: true,
    plateCleared: true,
    lastJobState: null,
    lastJobFile: null,
    lastKlippy: null,
    finishedAt: null,
    pause: null,
    manualBy: null,
    lastControlAt: null,
  });
  await t.farm.reload(created.id);
}

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);

/** The latest message of the chat whose text now starts with `start`, as the chat sees it. */
function shown(chatId: number, start: string) {
  return sentTo(chatId)
    .map((message) => {
      const edit = telegram.edits
        .filter((e) => e.chatId === chatId && e.messageId === message.messageId)
        .at(-1);
      return {
        messageId: message.messageId,
        text: edit?.text ?? message.text,
        buttons: edit?.buttons ?? message.buttons,
      };
    })
    .filter((message) => message.text.startsWith(start))
    .at(-1);
}

async function press(chatId: number, messageId: number, data: string) {
  const id = telegram.press(chatId, messageId, data);
  await waitFor(() => telegram.answers.some((a) => a.id === id), `an answer to ${data}`);
  await reminders.refresh();
  return telegram.answers.find((a) => a.id === id);
}

beforeAll(async () => {
  t = await createTestApp();
  farmId = (await t.locations.default()).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const socksUser = await t.createUser('socks', 'meow-meow', ['operator']);
  socksId = socksUser.id;
  // Socks is on shift all Monday (the clock stands on a Monday, the zone is UTC): a private chat is
  // reminded only for the people on shift; the group chat whoever is.
  await t.schedules.setPersonSchedule(
    socksUser.id,
    farmId,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  const admin = await t.login('whiskers', 'purr-purr');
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
  for (const [chatId, chatKind] of [
    [SOCKS, 'private'],
    [GROUP, 'group'],
  ] as const) {
    const code = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: socks },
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
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, { token });
  telegram = await FakeTelegram.start();
  const links = new LinkCache(client, 0);
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links,
    onOnMyWayChange: () => reminders.refresh(),
    onError: (error) => errors.push(error),
  });
  reminders = new VisitReminders({
    client,
    links,
    ...botOutbox(bot.api),
    onError: (error) => errors.push(error),
  });
  void bot.start();
  await reminders.refresh();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('visit reminders per location', () => {
  it('with one location the bot says no location name', async () => {
    await waitingPrinter('Luna', null);
    await reminders.refresh();
    const reminder = shown(SOCKS, 'Time to go');
    expect(reminder?.text).toBe('Time to go to the farm: Luna (1 printer)');
    expect(reminder?.buttons).toEqual([{ text: 'I’m going', data: buttonData(GOING, farmId) }]);
  });

  it('the reminder for a home printer names the location', async () => {
    homeId = (await t.locations.create({ name: 'Home', timeZone: null })).id;
    // Socks is on shift at home all Monday too.
    await t.schedules.setPersonSchedule(
      socksId,
      homeId,
      [{ day: 1, from: '00:00', to: '23:59' }],
      t.clock.now(),
    );
    sofaId = (
      await t.places.create({
        name: 'Sofa',
        kind: 'table',
        rows: 1,
        columns: 1,
        locationId: homeId,
      })
    ).id;
    await t.farm.refreshAll();
    t.clock.advance(MIN);
    await waitingPrinter('Smokey', sofaId);
    await reminders.refresh();
    expect(shown(SOCKS, 'Time to go to the farm (Home)')?.text).toBe(
      'Time to go to the farm (Home): Smokey (1 printer)',
    );
    expect(shown(GROUP, 'Time to go to the farm (Home)')).toBeDefined();
    // The reminder sent before names its location now that there are two.
    expect(shown(SOCKS, 'Time to go to the farm (Farm)')?.text).toBe(
      'Time to go to the farm (Farm): Luna (1 printer)',
    );
  });

  it('the "I’m going" button carries its location and answers for it only', async () => {
    const home = shown(SOCKS, 'Time to go to the farm (Home)');
    expect(home?.buttons).toEqual([{ text: 'I’m going', data: buttonData(GOING, homeId) }]);
    expect(Buffer.byteLength(buttonData(NOT_GOING, homeId))).toBeLessThanOrEqual(64);

    const answer = await press(SOCKS, home?.messageId ?? 0, buttonData(GOING, homeId));
    expect(answer?.text).toBe('Everyone else now sees that you are on your way.');
    expect(t.farm.onMyWay(homeId)?.username).toBe('socks');
    expect(t.farm.onMyWay(farmId)).toBeNull();

    // Only the home reminder changed; the farm one still asks for an answer.
    expect(shown(SOCKS, 'Time to go to the farm (Home)')).toMatchObject({
      buttons: [{ text: 'Not going', data: buttonData(NOT_GOING, homeId) }],
    });
    expect(shown(GROUP, 'Time to go to the farm (Home)')?.text).toContain('socks is on the way');
    expect(shown(SOCKS, 'Time to go to the farm (Farm)')?.buttons).toEqual([
      { text: 'I’m going', data: buttonData(GOING, farmId) },
    ]);
    expect(shown(GROUP, 'Time to go to the farm (Farm)')?.text).not.toContain('on the way');
  });

  it('"Not going" takes back the answer for its location', async () => {
    const home = shown(SOCKS, 'Time to go to the farm (Home)');
    const answer = await press(SOCKS, home?.messageId ?? 0, buttonData(NOT_GOING, homeId));
    expect(answer?.text).toBe('Taken back. Everyone is reminded again.');
    expect(t.farm.onMyWay(homeId)).toBeNull();
  });

  it('asks for a location when an old button has none and the farm has several', async () => {
    const farm = shown(SOCKS, 'Time to go to the farm (Farm)');
    const answer = await press(SOCKS, farm?.messageId ?? 0, GOING);
    expect(answer?.text).toBe('Choose a location: the farm has more than one.');
    expect(errors).toEqual([]);
  });
});
