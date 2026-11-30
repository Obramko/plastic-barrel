import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Api } from 'grammy';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DayThreads } from './day-thread.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { ChannelRecord } from './record.ts';

// Monday 26 October 2026 on a farm in UTC; the test clock starts at 03:00. Ginger works Mondays
// 09:00-15:00 and has linked a private chat; Whiskers works 10:00-12:00 and has not.
let t: TestApp;
let fake: FakeTelegram;
let api: Api;
let client: ReturnType<typeof createPlasticBarrelClient>;
let baseUrl: string;
let admin: string;
let token: string;
let gingerId: string;
let whiskersId: string;
let locationId: string;
const errors: unknown[] = [];
const running: DayThreads[] = [];

const GINGER = 1001;
const GROUP = -100500;

async function link(address: number, chatKind: 'private' | 'group', cookie: string) {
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
      address: String(address),
      code: code.json().code,
      chatKind,
      ...(chatKind === 'private' ? { actor: String(address) } : {}),
    },
  });
  expect(redeemed.statusCode).toBe(200);
}

async function linkGroup(address: number, settings: object = {}): Promise<void> {
  await link(address, 'group', admin);
  const saved = await t.app.inject({
    method: 'PUT',
    url: `/api/channel-links/telegram/${address}/settings`,
    cookies: { pb_session: admin },
    payload: settings,
  });
  expect(saved.statusCode).toBe(200);
}

async function setFarm(payload: object): Promise<void> {
  const response = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tabby', 'purr-purr', ['admin']);
  admin = await t.login('tabby', 'purr-purr');
  gingerId = (await t.createUser('ginger', 'meow-meow', ['operator'])).id;
  whiskersId = (await t.createUser('whiskers', 'mrrp-mrrp', ['operator'])).id;
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view', 'presence.view'],
    },
  });
  token = created.json().token as string;
  locationId = (await t.locations.list())[0]?.id ?? '';
  const now = t.clock.now();
  await t.schedules.setPersonSchedule(
    gingerId,
    locationId,
    [{ day: 1, from: '09:00', to: '15:00' }],
    now,
  );
  await t.schedules.setPersonSchedule(
    whiskersId,
    locationId,
    [{ day: 1, from: '10:00', to: '12:00' }],
    now,
  );
  await link(GINGER, 'private', await t.login('ginger', 'meow-meow'));
  await setFarm({ notificationGroupS: 0 });
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  fake = await FakeTelegram.start();
  fake.now = () => t.clock.now().getTime();
  api = new Api('123:test', { apiRoot: fake.apiRoot });
}, 30_000);

afterEach(async () => {
  for (const threads of running.splice(0)) await threads.stop();
  expect(errors.splice(0)).toEqual([]);
});

afterAll(async () => {
  await fake?.stop();
  await t?.close();
});

function threads(record?: ChannelRecord): DayThreads {
  const made = new DayThreads({
    client,
    links: new LinkCache(client, 0),
    api,
    botId: () => 1,
    ...(record === undefined ? {} : { record }),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });
  running.push(made);
  return made;
}

function newRecord(): ChannelRecord {
  return new ChannelRecord({ client, onError: (error) => errors.push(error) });
}

/** Says a change of presence for someone, as an admin does on the web. */
async function say(userId: string, change: object): Promise<void> {
  const said = await t.app.inject({
    method: 'POST',
    url: '/api/presence/changes',
    cookies: { pb_session: admin },
    payload: { locationId, userId, ...change },
  });
  expect(said.statusCode).toBe(201);
}

const sentTo = (chatId: number) => fake.sent.filter((message) => message.chatId === chatId);
const editsOf = (chatId: number) => fake.edits.filter((edit) => edit.chatId === chatId);
/** What the group's head shows now. */
const headText = (chatId: number, messageId: number) =>
  (
    fake.edits.findLast((edit) => edit.chatId === chatId && edit.messageId === messageId) ??
    fake.sent.find((message) => message.chatId === chatId && message.messageId === messageId)
  )?.text ?? '';

describe('the day thread of a Telegram group', () => {
  let head = 0;

  it('posts a silent head message at the opening time and pins it without a sound', async () => {
    await linkGroup(GROUP);
    const record = newRecord();
    const day = threads(record);
    await day.poll();
    expect(sentTo(GROUP)).toEqual([]);
    expect(day.headOf(String(GROUP))).toBeNull();

    t.clock.set(new Date('2026-10-26T07:05:00Z'));
    await day.poll();
    const [sent] = sentTo(GROUP);
    head = sent?.messageId ?? 0;
    expect(sent?.silent).toBe(true);
    expect(sent?.text.split('\n')[0]).toBe('Monday 26 October');
    expect(sent?.text).toContain('ginger 09:00–15:00');
    expect(sent?.text).toContain('whiskers 10:00–12:00');
    expect(sent?.entities).toContainEqual(
      expect.objectContaining({
        type: 'text_mention',
        user: expect.objectContaining({ id: GINGER }),
      }),
    );
    expect(sent?.rows.at(-1)?.map((button) => button.data)).toEqual([
      'dp:leaving',
      'dp:skip',
      'dp:dropby',
    ]);
    expect(fake.pins).toEqual([
      { method: 'pinChatMessage', chatId: GROUP, messageId: head, silent: true },
    ]);
    expect(day.headOf(String(GROUP))).toBe(head);
    await record.whenIdle();
    const recorded = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('ref', '=', String(head))
      .where('address', '=', String(GROUP))
      .executeTakeFirst();
    expect(recorded).toMatchObject({ shelf: 'visit', state: null, rang: false });
  });

  it('finds its head again after a restart and edits it only when what it shows changes', async () => {
    const day = threads(newRecord());
    day.restore(await newRecord().editable());
    await day.poll();
    expect(sentTo(GROUP)).toHaveLength(1);
    expect(day.headOf(String(GROUP))).toBe(head);
    // Nothing changed since the run before: Telegram refuses the edit as not modified, which is fine.
    await day.poll();
    await say(whiskersId, {
      kind: 'not_coming',
      from: '2026-10-26T00:00:00.000Z',
      to: '2026-10-27T00:00:00.000Z',
    });
    const before = editsOf(GROUP).length;
    await day.poll();
    expect(editsOf(GROUP)).toHaveLength(before + 1);
    expect(headText(GROUP, head)).toContain('whiskers not coming today');
    expect(sentTo(GROUP)).toHaveLength(1);
  });

  it('finds its head by the pinned message when the record lost it', async () => {
    const day = threads();
    await day.poll();
    expect(sentTo(GROUP)).toHaveLength(1);
    expect(day.headOf(String(GROUP))).toBe(head);
  });

  it('waits a grouping window between two edits', async () => {
    await setFarm({ notificationGroupS: 60 });
    const day = threads();
    await day.poll();
    const before = editsOf(GROUP).length;
    await say(gingerId, {
      kind: 'coming',
      from: '2026-10-26T16:00:00.000Z',
      to: '2026-10-26T17:00:00.000Z',
    });
    await day.poll();
    expect(editsOf(GROUP)).toHaveLength(before);
    t.clock.advance(61_000);
    await day.poll();
    expect(editsOf(GROUP)).toHaveLength(before + 1);
    await setFarm({ notificationGroupS: 0 });
  });

  it('posts and pins the head again when it was deleted', async () => {
    const day = threads();
    await day.poll();
    fake.uneditable.set(head, 'Bad Request: message to edit not found');
    await say(gingerId, {
      kind: 'coming',
      from: '2026-10-26T18:00:00.000Z',
      to: '2026-10-26T19:00:00.000Z',
    });
    await day.poll();
    const again = sentTo(GROUP).at(-1);
    expect(again?.messageId).not.toBe(head);
    expect(fake.pinned.get(GROUP)).toBe(again?.messageId);
    expect(day.headOf(String(GROUP))).toBe(again?.messageId);
    head = again?.messageId ?? 0;
  });

  it('opens the next day with a new head, pinned in place of the day before', async () => {
    const day = threads(newRecord());
    day.restore(await newRecord().editable());
    t.clock.set(new Date('2026-10-27T03:00:00Z'));
    await day.poll();
    expect(day.headOf(String(GROUP))).toBeNull();
    t.clock.set(new Date('2026-10-27T07:01:00Z'));
    await day.poll();
    const today = sentTo(GROUP).at(-1);
    expect(today?.text.split('\n')[0]).toBe('Tuesday 27 October');
    expect(fake.pins.slice(-2)).toEqual([
      { method: 'pinChatMessage', chatId: GROUP, messageId: today?.messageId, silent: true },
      { method: 'unpinChatMessage', chatId: GROUP, messageId: head, silent: false },
    ]);
  });

  it('keeps a head unpinned where the bot may not pin, and none with the day thread off', async () => {
    const NO_PIN = -100600;
    const OFF = -100700;
    await linkGroup(NO_PIN);
    await linkGroup(OFF, { dayThread: 'off' });
    fake.cannotPin.add(NO_PIN);
    const day = threads();
    await day.poll();
    expect(sentTo(NO_PIN)).toHaveLength(1);
    expect(fake.pinned.has(NO_PIN)).toBe(false);
    expect(sentTo(OFF)).toEqual([]);
  });

  it('opens with the first person on shift', async () => {
    const FIRST = -100800;
    await linkGroup(FIRST, { openAt: 'first_on_shift' });
    t.clock.set(new Date('2026-10-26T08:00:00Z'));
    const day = threads();
    await day.poll();
    expect(sentTo(FIRST)).toEqual([]);
    t.clock.set(new Date('2026-10-26T09:01:00Z'));
    await day.poll();
    expect(sentTo(FIRST)).toHaveLength(1);
  });
  it('reads the farm in one request at each look', async () => {
    const asked: string[] = [];
    const counting = createPlasticBarrelClient(baseUrl, {
      token,
      fetch: (input) => {
        const request = input as Request;
        asked.push(`${request.method} ${new URL(request.url).pathname}`);
        return fetch(input);
      },
    });
    const day = new DayThreads({
      client: counting,
      links: new LinkCache(client, 0),
      api,
      botId: () => 1,
      clock: t.clock,
      onError: (error) => errors.push(error),
    });
    running.push(day);
    await day.poll();
    expect(sentTo(GROUP).length).toBeGreaterThan(0);
    expect(asked).toEqual(['POST /api/reads']);
  });
});
