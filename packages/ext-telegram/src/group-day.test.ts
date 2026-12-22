import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import type { ChannelLink, FarmEvent, PresenceNoted } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Api, type Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { DayReplies, LeftOut } from './day-replies.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { visitOutbox } from './reminders.ts';

// Monday 26 October 2026 on a farm in UTC; the test clock starts at 03:00 and moves to 10:30, when
// Ginger (09:00-15:00, private chat linked) is on shift and Whiskers (10:00-12:00) has no chat.
let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let client: ReturnType<typeof createPlasticBarrelClient>;
let links: LinkCache;
let gingerId: string;
let locationId: string;
const errors: unknown[] = [];
const noted: PresenceNoted[] = [];
const onMyWay: Array<{ group: string; sender: string; going: boolean }> = [];

const GINGER = 2001;
const PUMPKIN = 2002;
const GROUP = -200500;
const HEAD = 77;

async function link(cookie: string, chatId: number, chatKind: 'private' | 'group', token: string) {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      channel: 'telegram',
      address: String(chatId),
      code: code.json().code,
      chatKind,
      ...(chatKind === 'private' ? { actor: String(chatId) } : {}),
    },
  });
  expect(redeemed.statusCode).toBe(200);
}

/** Presses a button under the group's head as `fromId`, and waits until the bot is done. */
async function press(data: string, fromId: number, chatId = GROUP, messageId = HEAD) {
  const id = telegram.press(chatId, messageId, data, {
    chatType: chatId < 0 ? 'group' : 'private',
    fromId,
  });
  for (let i = 0; i < 300 && !telegram.handled(id); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return telegram.answers.find((answer) => answer.id === id);
}

beforeAll(async () => {
  t = await createTestApp();
  locationId = (await t.locations.default()).id;
  await t.createUser('tabby', 'purr-purr', ['admin']);
  gingerId = (await t.createUser('ginger', 'meow-meow', ['operator'])).id;
  await t.createUser('pumpkin', 'mrrp-mrrp', ['operator']);
  const admin = await t.login('tabby', 'purr-purr');
  await t.schedules.setPersonSchedule(
    gingerId,
    locationId,
    [{ day: 1, from: '09:00', to: '15:00' }],
    t.clock.now(),
  );
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view', 'presence.view'],
    },
  });
  const token = created.json().token as string;
  await link(await t.login('ginger', 'meow-meow'), GINGER, 'private', token);
  await link(admin, GROUP, 'group', token);
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  links = new LinkCache(client, 0);
  telegram = await FakeTelegram.start();
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links,
    clock: t.clock,
    onPresenceNoted: (one) => {
      noted.push(one);
    },
    onGroupOnMyWay: (group, sender, going) => {
      onMyWay.push({ group: group.address, sender: sender.address, going });
    },
    onError: (error) => errors.push(error),
  });
  void bot.start();
  t.clock.set(new Date('2026-10-26T10:30:00Z'));
}, 30_000);

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
  expect(errors).toEqual([]);
});

describe('the presence buttons under a group’s head message', () => {
  it('Leaving now acts at once for whoever pressed it, and the group hears of it', async () => {
    const answer = await press('dp:leaving', GINGER);
    expect(answer).toMatchObject({ text: 'Noted: you are leaving now.', alert: false });
    const changes = await t.schedules.changes(locationId, new Date('2026-10-01T00:00:00Z'));
    expect(changes.at(-1)).toMatchObject({ kind: 'leave_at', userId: gingerId });
    expect(noted.at(-1)).toMatchObject({
      chat: { address: String(GINGER) },
      origin: String(GROUP),
      parsed: { kind: 'leaving' },
    });
  });

  it('a button that needs a time asks in the presser’s private chat', async () => {
    const before = telegram.sent.length;
    const answer = await press('dp:staying', GINGER);
    expect(answer).toMatchObject({
      text: 'The question is in your private chat with the bot.',
      alert: false,
    });
    const question = telegram.sent.slice(before).find((message) => message.chatId === GINGER);
    expect(question?.text).toBe('Until when do you stay?');
    expect(question?.buttons[0]?.text).toBe('One more hour');
    await press(question?.buttons[0]?.data ?? '', GINGER, GINGER, question?.messageId ?? 0);
    expect(noted.at(-1)).toMatchObject({ origin: String(GROUP), parsed: { kind: 'staying' } });
  });

  it('asks someone without a linked private chat to link it first', async () => {
    const answer = await press('dp:break', PUMPKIN);
    expect(answer).toMatchObject({
      text: 'Link your own chat with this bot first, then press the button again.',
      alert: true,
    });
  });

  it('I’m going in the group is told to the day thread', async () => {
    // Luna waits for a check, so the farm needs a visit.
    const luna = await t.printers.create({
      adapter: 'moonraker',
      name: 'Luna',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: 'cat-key',
    });
    await t.printers.updateRuntime(luna.id, {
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
    await t.farm.reload(luna.id);
    const answer = await press(`on_my_way:${locationId}`, GINGER);
    expect(answer?.alert).toBe(false);
    expect(onMyWay.at(-1)).toEqual({
      group: String(GROUP),
      sender: String(GINGER),
      going: true,
    });
  });
});

describe('the replies under a group’s head message', () => {
  function replies(head: number | null = HEAD): DayReplies {
    return new DayReplies({
      links,
      api: new Api('123:test', { apiRoot: telegram.apiRoot }),
      threads: {
        headOf: () => head,
        nextVisitAt: () => '2026-10-26T14:00:00.000Z',
        peopleToday: async () => ({
          people: [
            {
              userId: gingerId,
              username: 'ginger',
              stretches: [{ from: '2026-10-26T09:00:00.000Z', to: '2026-10-26T15:00:00.000Z' }],
              breaks: [],
              away: false,
            },
          ],
          actors: new Map([[gingerId, String(GINGER)]]),
        }),
      },
      clock: t.clock,
      onError: (error) => errors.push(error),
    });
  }

  const lastInGroup = () => telegram.sent.filter((message) => message.chatId === GROUP).at(-1);

  it('danger quotes the head, rings and mentions the people on shift', async () => {
    const event: FarmEvent = {
      id: crypto.randomUUID(),
      kind: 'printer_warning',
      printerId: null,
      printerName: 'Tiger',
      reason: 'left_on',
      createdAt: '2026-10-26T10:00:00.000Z',
    };
    await replies().notification(event);
    const sent = lastInGroup();
    expect(sent?.replyTo).toBe(HEAD);
    expect(sent?.silent).toBe(false);
    expect(sent?.text).toMatch(/^Tiger.* ginger$/);
    expect(sent?.entities).toEqual([
      {
        type: 'text_mention',
        offset: (sent?.text.length ?? 0) - 'ginger'.length,
        length: 'ginger'.length,
        user: { id: GINGER, is_bot: false, first_name: 'ginger' },
      },
    ]);
  });

  it('a trace of presence is a silent reply without a mention', async () => {
    const group = (await links.get(String(GROUP))) as ChannelLink;
    const sender = (await links.get(String(GINGER))) as ChannelLink;
    await replies().onMyWay(group, sender, true);
    const sent = lastInGroup();
    expect(sent).toMatchObject({
      text: 'ginger is going to the 14:00 visit',
      silent: true,
      replyTo: HEAD,
      entities: [],
    });
  });

  it('Time to go goes under the head with a mention; other visit messages stay out', async () => {
    const visits = replies().visits(
      visitOutbox(new Api('123:test', { apiRoot: telegram.apiRoot })),
    );
    const rows = [[{ text: 'I’m going', data: `on_my_way:${locationId}` }]];
    await visits.send(String(GROUP), 'Time to go: visit at 14:00', rows, true);
    const sent = lastInGroup();
    expect(sent).toMatchObject({
      text: 'Time to go: visit at 14:00\nginger',
      replyTo: HEAD,
      silent: false,
    });
    expect(sent?.entities).toHaveLength(1);
    await expect(visits.send(String(GROUP), 'Visit at 14:00', rows, false)).rejects.toBeInstanceOf(
      LeftOut,
    );
    // A private chat gets visit messages as before.
    await visits.send(String(GINGER), 'Visit at 14:00', rows, false);
    expect(telegram.sent.at(-1)).toMatchObject({ chatId: GINGER, replyTo: null });
  });

  it('before the day’s head is posted, a reply goes out as a message of its own', async () => {
    const group = (await links.get(String(GROUP))) as ChannelLink;
    const sender = (await links.get(String(GINGER))) as ChannelLink;
    await replies(null).onMyWay(group, sender, false);
    expect(lastInGroup()).toMatchObject({ text: 'ginger is not going after all', replyTo: null });
  });
});
