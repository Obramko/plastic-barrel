import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { buttonData, GOING, VisitMessages, visitButtonData } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { visitOutbox } from './reminders.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let visits: VisitMessages;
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
    restartAfterPrint: null,
    filamentOut: false,
    filamentOutTool: null,
    emptied: null,
    repair: null,
  });
  await t.farm.reload(created.id);
}

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);

/**
 * A message without the greeting of the first message of a stretch (notifications design 5.8):
 * Socks's stretch began at midnight, and with no record of what was sent every call greets.
 */
function withoutGreeting(text: string): string {
  return text
    .replace('Good morning. ', '')
    .replace('\nNothing happened while nobody was here.', '');
}

/**
 * The latest message of the chat whose text, without its greeting, now starts with `start`, as the
 * chat sees it.
 */
function shown(chatId: number, start: string) {
  const deleted = new Set(
    telegram.deleted.filter((d) => d.chatId === chatId).map((d) => d.messageId),
  );
  return sentTo(chatId)
    .filter((message) => !deleted.has(message.messageId))
    .map((message) => {
      const edit = telegram.edits
        .filter((e) => e.chatId === chatId && e.messageId === message.messageId)
        .at(-1);
      return {
        messageId: message.messageId,
        text: withoutGreeting(edit?.text ?? message.text),
        greeted: (edit?.text ?? message.text).includes('Good morning.'),
        buttons: edit?.buttons ?? message.buttons,
      };
    })
    .filter((message) => message.text.startsWith(start))
    .at(-1);
}

async function press(chatId: number, messageId: number, data: string) {
  const id = telegram.press(chatId, messageId, data);
  await waitFor(() => telegram.answers.some((a) => a.id === id), `an answer to ${data}`);
  await visits.refresh();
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
    onOnMyWayChange: () => visits.refresh(),
    onError: (error) => errors.push(error),
  });
  visits = new VisitMessages({
    client,
    channel: 'telegram',
    links,
    ...visitOutbox(bot.api),
    onError: (error) => errors.push(error),
  });
  void bot.start();
  await visits.refresh();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('visit messages per location', () => {
  it('with one location the bot says no location name', async () => {
    await waitingPrinter('Luna', null);
    await visits.refresh();
    const call = shown(SOCKS, 'Time to go');
    expect(call?.text).toBe('Time to go: Luna (1 printer)\nCheck: Luna');
    expect(call?.greeted).toBe(true);
    expect(call?.buttons).toEqual([
      { text: 'I’m going', data: visitButtonData('going', farmId) },
      { text: 'Not going', data: visitButtonData('decline', farmId) },
    ]);
  });

  it('the message about a home printer names the location', async () => {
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
    await visits.refresh();
    expect(shown(SOCKS, 'Home. Time to go')?.text).toBe(
      'Home. Time to go: Smokey (1 printer)\nCheck: Smokey',
    );
    expect(shown(GROUP, 'Home. Time to go')).toBeDefined();
    // The message sent before names its location now that there are two.
    expect(shown(SOCKS, 'Farm. Time to go')?.text).toBe(
      'Farm. Time to go: Luna (1 printer)\nCheck: Luna',
    );
  });

  it('the "I’m going" button carries its location and answers for it only', async () => {
    const home = shown(SOCKS, 'Home. Time to go');
    expect(Buffer.byteLength(visitButtonData('not_going', homeId))).toBeLessThanOrEqual(64);
    const answer = await press(SOCKS, home?.messageId ?? 0, visitButtonData('going', homeId));
    expect(answer?.text).toBe('Everyone else now sees that you are on your way.');
    expect(t.farm.onMyWay(homeId)?.username).toBe('socks');
    expect(t.farm.onMyWay(farmId)).toBeNull();

    // Only the home message changed; the farm one still asks for an answer.
    expect(shown(SOCKS, 'Home. You are on the way')).toMatchObject({
      buttons: [{ text: 'Not going', data: visitButtonData('not_going', homeId) }],
    });
    expect(shown(GROUP, 'Home. socks is on the way')).toBeDefined();
    expect(shown(SOCKS, 'Farm. Time to go')?.buttons).toEqual([
      { text: 'I’m going', data: visitButtonData('going', farmId) },
      { text: 'Not going', data: visitButtonData('decline', farmId) },
    ]);
  });

  it('"Not going" takes back the answer for its location', async () => {
    const home = shown(SOCKS, 'Home. You are on the way');
    const answer = await press(SOCKS, home?.messageId ?? 0, visitButtonData('not_going', homeId));
    expect(answer?.text).toBe('Taken back. Everyone is reminded again.');
    expect(t.farm.onMyWay(homeId)).toBeNull();
  });

  it('asks for a location when an old button has none and the farm has several', async () => {
    const farm = shown(SOCKS, 'Farm. Time to go');
    const answer = await press(SOCKS, farm?.messageId ?? 0, GOING);
    expect(answer?.text).toBe('Choose a location: the farm has more than one.');
    // An old button with its location still answers.
    expect(buttonData(GOING, farmId)).toBe(`on_my_way:${farmId}`);
    expect(errors).toEqual([]);
  });
});
