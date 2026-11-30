import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { ChannelRecord, LinkCache } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ChatApi } from './chat-api.ts';
import type { ChatMessage } from './chat-types.ts';
import { DayThreads, type DayThreadsOptions } from './day-thread.ts';
import { FakeChat } from './fake-chat.ts';
import { presenceButtons } from './space-presence.ts';

// Monday 26 October 2026 on a farm in UTC; the test clock starts at 03:00. Ginger works Mondays
// 09:00-15:00 and has linked a direct message; Whiskers works 10:00-12:00 and has not.
let t: TestApp;
let fake: FakeChat;
let client: ReturnType<typeof createPlasticBarrelClient>;
let baseUrl: string;
let admin: string;
let token: string;
let gingerId: string;
let whiskersId: string;
let locationId: string;
const errors: unknown[] = [];
const running: DayThreads[] = [];

const GINGER_DM = 'spaces/AAAAginger';
const GINGER = 'users/1001';

async function linkSpace(space: string, settings: object = {}): Promise<void> {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: admin },
    payload: { channel: 'google-chat' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      channel: 'google-chat',
      address: space,
      code: code.json().code,
      chatKind: 'group',
      title: 'Cat farm',
    },
  });
  expect(redeemed.statusCode).toBe(200);
  const saved = await t.app.inject({
    method: 'PUT',
    url: `/api/channel-links/google-chat/${encodeURIComponent(space)}/settings`,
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
      name: 'google-chat',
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
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: await t.login('ginger', 'meow-meow') },
    payload: { channel: 'google-chat' },
  });
  await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      channel: 'google-chat',
      address: GINGER_DM,
      code: code.json().code,
      chatKind: 'private',
      actor: GINGER,
    },
  });
  await setFarm({ notificationGroupS: 0 });
  baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  fake = await FakeChat.start();
}, 30_000);

afterEach(async () => {
  for (const threads of running.splice(0)) await threads.stop();
  expect(errors.splice(0)).toEqual([]);
});

afterAll(async () => {
  await fake?.stop();
  await t?.close();
});

function threads(record?: ChannelRecord, extra?: DayThreadsOptions['extra']): DayThreads {
  const made = new DayThreads({
    ...(extra === undefined ? {} : { extra }),
    client,
    links: new LinkCache(client, 0, 'google-chat'),
    chat: new ChatApi({
      root: fake.url,
      tokens: { get: async () => 'ya29.test', invalidate: () => {} },
      gapMs: 0,
    }),
    ...(record === undefined ? {} : { record }),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });
  running.push(made);
  return made;
}

function newRecord(): ChannelRecord {
  return new ChannelRecord({
    client,
    channel: 'google-chat',
    onError: (error) => errors.push(error),
  });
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

/** The text of every paragraph of a message's card, one string. */
function cardText(message: ChatMessage | undefined): string {
  return (
    message?.cardsV2
      ?.flatMap((card) => card.card.sections.flatMap((section) => section.widgets))
      .flatMap((widget) => ('textParagraph' in widget ? [widget.textParagraph.text] : []))
      .join('\n') ?? ''
  );
}

const writes = (space: string, method: string) =>
  fake.requests.filter((request) => request.method === method && request.path.includes(space));

describe('the day thread of a space', () => {
  const SPACE = 'spaces/AAAAcatfarm';
  const HEAD = `${SPACE}/messages/client-pb-day-2026-10-26`;

  it('opens at the opening time with a head message in a thread of its own', async () => {
    await linkSpace(SPACE);
    const record = newRecord();
    const day = threads(record);
    await day.poll();
    expect(fake.messagesIn(SPACE)).toEqual([]);
    expect(day.threadOf(SPACE)).toBeNull();

    t.clock.set(new Date('2026-10-26T07:05:00Z'));
    await day.poll();
    const [head] = fake.messagesIn(SPACE);
    expect(head?.name).toBe(HEAD);
    expect(head?.text).toBe('Monday 26 October');
    expect(head?.thread?.threadKey).toBe('pb-day-2026-10-26');
    expect(new URLSearchParams(writes(SPACE, 'POST')[0]?.query).get('messageReplyOption')).toBe(
      'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD',
    );
    expect(day.threadOf(SPACE)).toBe('pb-day-2026-10-26');
    expect(cardText(head)).toContain('<users/1001> 09:00–15:00');
    expect(cardText(head)).toContain('whiskers 10:00–12:00');
    await record.whenIdle();
    const recorded = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('ref', '=', HEAD)
      .executeTakeFirst();
    expect(recorded).toMatchObject({ address: SPACE, shelf: 'visit' });
  });

  it('edits the head only when what it shows changes', async () => {
    const day = threads();
    await day.poll();
    // The head of a run before is edited to what the farm says now, once.
    expect(writes(SPACE, 'PATCH')).toHaveLength(1);
    await day.poll();
    expect(writes(SPACE, 'PATCH')).toHaveLength(1);
    await say(whiskersId, {
      kind: 'not_coming',
      from: '2026-10-26T00:00:00.000Z',
      to: '2026-10-27T00:00:00.000Z',
    });
    await day.poll();
    expect(writes(SPACE, 'PATCH')).toHaveLength(2);
    expect(cardText(fake.messages.get(HEAD))).toContain('whiskers not coming today');
    expect(fake.messagesIn(SPACE)).toHaveLength(1);
  });

  it('waits a grouping window between two edits', async () => {
    await setFarm({ notificationGroupS: 60 });
    const day = threads();
    await day.poll();
    const before = writes(SPACE, 'PATCH').length;
    await say(gingerId, {
      kind: 'coming',
      from: '2026-10-26T16:00:00.000Z',
      to: '2026-10-26T17:00:00.000Z',
    });
    await day.poll();
    expect(writes(SPACE, 'PATCH')).toHaveLength(before);
    t.clock.advance(61_000);
    await day.poll();
    expect(writes(SPACE, 'PATCH')).toHaveLength(before + 1);
    await setFarm({ notificationGroupS: 0 });
  });

  it('finds its head again after a restart, from the record or by its own id', async () => {
    const day = threads();
    day.restore(await newRecord().editable());
    await day.poll();
    expect(fake.messagesIn(SPACE)).toHaveLength(1);
    // A run that lost the record sends the same id, and Chat answers with the head it has.
    await threads().poll();
    expect(fake.messagesIn(SPACE)).toHaveLength(1);
  });

  it('sends the head again into the thread when it was deleted', async () => {
    const day = threads();
    day.restore(await newRecord().editable());
    await day.poll();
    const thread = fake.messages.get(HEAD)?.thread?.name;
    fake.messages.delete(HEAD);
    await say(gingerId, {
      kind: 'coming',
      from: '2026-10-26T18:00:00.000Z',
      to: '2026-10-26T19:00:00.000Z',
    });
    await day.poll();
    const [again] = fake.messagesIn(SPACE);
    expect(again?.name).toBe(`${HEAD}-2`);
    expect(again?.thread?.name).toBe(thread);
  });

  it('carries the presence buttons under who will be there', async () => {
    const day = threads(undefined, (space, several) => ({
      who_will_be_there: presenceButtons(space.language, several),
    }));
    day.restore(await newRecord().editable());
    await day.poll();
    const head = fake.messagesIn(SPACE).at(-1);
    const who = head?.cardsV2?.[0]?.card.sections.find(
      (section) => section.header === 'Who will be there',
    );
    const buttons = who?.widgets.flatMap((widget) =>
      'buttonList' in widget ? widget.buttonList.buttons.map((button) => button.text) : [],
    );
    expect(buttons).toEqual([
      'Staying until…',
      'Coming…',
      'Break…',
      'Leaving now',
      'Not coming today',
      'More…',
    ]);
  });

  it('opens with the first person on shift, and not at all with the day thread off', async () => {
    const FIRST = 'spaces/AAAAfirst';
    const OFF = 'spaces/AAAAoff';
    await linkSpace(FIRST, { openAt: 'first_on_shift' });
    await linkSpace(OFF, { dayThread: 'off' });
    const day = threads();
    await day.poll();
    expect(fake.messagesIn(FIRST)).toEqual([]);
    t.clock.set(new Date('2026-10-26T09:01:00Z'));
    await day.poll();
    expect(fake.messagesIn(FIRST)).toHaveLength(1);
    expect(fake.messagesIn(OFF)).toEqual([]);
  });
});

describe('the farm a day thread reads', () => {
  it('comes in one request at each look', async () => {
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
      links: new LinkCache(client, 0, 'google-chat'),
      chat: new ChatApi({
        root: fake.url,
        tokens: { get: async () => 'ya29.test', invalidate: () => {} },
        gapMs: 0,
      }),
      clock: t.clock,
      onError: (error) => errors.push(error),
    });
    running.push(day);
    await day.poll();
    expect(asked).toEqual(['POST /api/reads']);
  });
});
