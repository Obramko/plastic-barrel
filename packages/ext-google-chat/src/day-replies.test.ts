import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import {
  type ChannelLink,
  type FarmEvent,
  LinkCache,
  locationNameOf,
} from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatApi } from './chat-api.ts';
import { DayReplies } from './day-replies.ts';
import { DayThreads } from './day-thread.ts';
import { FakeChat } from './fake-chat.ts';
import { ChatOutbox, LeftOut } from './outbox.ts';

// Monday 26 October 2026 on a farm in UTC, 10:00. Ginger works 09:00-15:00 and Socks 16:00-19:00;
// both linked their direct messages. The space "Cat farm" keeps a day thread.
let t: TestApp;
let fake: FakeChat;
let client: ReturnType<typeof createPlasticBarrelClient>;
let admin: string;
let token: string;
let links: LinkCache;
let threads: DayThreads;
let replies: DayReplies;
let printerId: string;
let locationId: string;
const errors: unknown[] = [];

const SPACE = 'spaces/AAAAcatfarm';
const GINGER = { space: 'spaces/AAAAginger', actor: 'users/1001' };
const SOCKS = { space: 'spaces/AAAAsocks', actor: 'users/1003' };

async function link(
  address: string,
  cookie: string,
  chatKind: 'private' | 'group',
  actor?: string,
) {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'google-chat' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      channel: 'google-chat',
      address,
      code: code.json().code,
      chatKind,
      ...(actor === undefined ? {} : { actor }),
    },
  });
  expect(redeemed.statusCode).toBe(200);
}

async function settings(payload: object): Promise<void> {
  const saved = await t.app.inject({
    method: 'PUT',
    url: `/api/channel-links/google-chat/${encodeURIComponent(SPACE)}/settings`,
    cookies: { pb_session: admin },
    payload,
  });
  expect(saved.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tabby', 'purr-purr', ['admin']);
  admin = await t.login('tabby', 'purr-purr');
  const gingerId = (await t.createUser('ginger', 'meow-meow', ['operator'])).id;
  const socksId = (await t.createUser('socks', 'mrrp-mrrp', ['operator'])).id;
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
    socksId,
    locationId,
    [{ day: 1, from: '16:00', to: '19:00' }],
    now,
  );
  await link(SPACE, admin, 'group');
  await link(GINGER.space, await t.login('ginger', 'meow-meow'), 'private', GINGER.actor);
  await link(SOCKS.space, await t.login('socks', 'mrrp-mrrp'), 'private', SOCKS.actor);
  printerId = (
    await t.printers.create({
      adapter: 'moonraker',
      name: 'Tiger',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: 'cat-key',
    })
  ).id;
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { notificationGroupS: 0 },
  });
  t.clock.set(new Date('2026-10-26T10:00:00Z'));
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  fake = await FakeChat.start();
}, 30_000);

beforeEach(async () => {
  await settings({});
  links = new LinkCache(client, 0, 'google-chat');
  const chat = new ChatApi({
    root: fake.url,
    tokens: { get: async () => 'ya29.test', invalidate: () => {} },
    gapMs: 0,
  });
  threads = new DayThreads({ client, links, chat, clock: t.clock, onError: (e) => errors.push(e) });
  await threads.poll();
  const outbox = new ChatOutbox({ chat, threadOf: (address) => threads.threadOf(address) });
  replies = new DayReplies({
    links,
    outbox,
    threads,
    locationName: locationNameOf(client),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });
});

afterEach(async () => {
  await threads.stop();
  expect(errors.splice(0)).toEqual([]);
});

afterAll(async () => {
  await fake?.stop();
  await t?.close();
});

const head = () => fake.messages.get(`${SPACE}/messages/client-pb-day-2026-10-26`);
const latest = () => fake.messagesIn(SPACE).at(-1);

async function space(): Promise<ChannelLink> {
  const found = await links.get(SPACE);
  if (found === null) throw new Error('Not linked');
  return found;
}

function danger(): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind: 'printer_warning',
    printerId,
    printerName: 'Tiger',
    reason: 'left_on',
    createdAt: '2026-10-26T10:00:00.000Z',
  };
}

const finished = (): FarmEvent => ({ ...danger(), kind: 'print_finished', reason: null });

describe('replies in the day thread', () => {
  it('replies about danger in the thread, mentioning the people on shift', async () => {
    await replies.notification(danger());
    const reply = latest();
    expect(reply?.text).toMatch(/^Tiger: .+ <users\/1001>$/);
    expect(reply?.thread?.name).toBe(head()?.thread?.name);
  });

  it('mentions everyone who comes today, or nobody, when the space says so', async () => {
    await settings({ mentionOnDanger: 'coming_today' });
    await replies.notification(danger());
    expect(latest()?.text).toMatch(/<users\/1001> <users\/1003>$/);
    await settings({ mentionOnDanger: 'nobody' });
    // Later than a warning that returns is held back.
    t.clock.set(new Date('2026-10-26T10:15:00Z'));
    try {
      await replies.notification(danger());
      expect(latest()?.text).not.toContain('<users/');
    } finally {
      t.clock.set(new Date('2026-10-26T10:00:00Z'));
    }
  });

  it('folds a burst of warnings into one message and holds back one that returns', async () => {
    const cats = [
      'Mittens',
      'Socks',
      'Luna',
      'Ginger',
      'Patches',
      'Oreo',
      'Pumpkin',
      'Smokey',
      'Salem',
      'Nala',
    ];
    const warn = (name: string): FarmEvent => ({
      ...danger(),
      printerId: `shelf-b-${name}`,
      printerName: name,
      reason: 'driver_overheating',
    });
    const before = fake.messagesIn(SPACE).length;
    try {
      // Ten printers on "Shelf B" warn within a minute: the group gets one message.
      for (const [index, name] of cats.entries()) {
        t.clock.set(new Date(Date.parse('2026-10-26T10:00:00Z') + index * 5_000));
        await replies.notification(warn(name));
      }
      expect(fake.messagesIn(SPACE)).toHaveLength(before + 1);
      const folded = latest()?.text ?? '';
      expect(folded.split('\n')[0]).toBe('10 notifications:');
      for (const name of cats) expect(folded).toContain(`${name}: `);
      expect(folded).toContain('<users/1001>');

      // Mittens clears and warns again three minutes later: nothing new.
      t.clock.set(new Date('2026-10-26T10:03:00Z'));
      await replies.notification(warn('Mittens'));
      expect(fake.messagesIn(SPACE)).toHaveLength(before + 1);

      // Back after a quarter of an hour, it is news again.
      t.clock.set(new Date('2026-10-26T10:15:00Z'));
      await replies.notification(warn('Mittens'));
      expect(fake.messagesIn(SPACE)).toHaveLength(before + 2);
    } finally {
      t.clock.set(new Date('2026-10-26T10:00:00Z'));
    }
  });

  it('leaves danger at another location to the group there, and takes it when there is none', async () => {
    const elsewhere = (await t.locations.create({ name: 'Workshop', timeZone: null })).id;
    const before = fake.messagesIn(SPACE).length;
    try {
      await settings({ locationId });
      t.clock.set(new Date('2026-10-26T10:30:00Z'));
      const socks = { ...danger(), printerId: 'socks', printerName: 'Socks' };
      await link('spaces/AAAAworkshop', admin, 'group');
      await t.channels.setSettings('google-chat', 'spaces/AAAAworkshop', {
        locationId: elsewhere,
        dayThread: 'off',
      });
      await replies.notification({ ...socks, locationIds: [elsewhere] });
      expect(fake.messagesIn(SPACE)).toHaveLength(before);
      await t.channels.deleteLink('google-chat', 'spaces/AAAAworkshop');
      await replies.notification({ ...socks, locationIds: [elsewhere] });
      expect(fake.messagesIn(SPACE)).toHaveLength(before + 1);
      // Ginger is on shift at the group's own location, not at the Workshop.
      expect(latest()?.text).not.toContain('<users/');
      expect(latest()?.text).toMatch(/^Workshop: Socks: /);
      // Danger at the space's own location that joins the reply is written as ever.
      await replies.notification({ ...danger(), locationIds: [locationId] });
      expect(latest()?.text).toMatch(/\nWorkshop: Socks: .*\nTiger: /);
    } finally {
      t.clock.set(new Date('2026-10-26T10:00:00Z'));
    }
  });

  it('keeps the danger out of a group whose Now row is off', async () => {
    await settings({ shelves: { now: 'off' } });
    const before = fake.messagesIn(SPACE).length;
    await replies.notification({ ...danger(), shelf: 'now' });
    expect(fake.messagesIn(SPACE)).toHaveLength(before);
  });

  it('keeps ordinary notifications out of the thread unless the space adds them', async () => {
    const link = await space();
    expect(replies.skipsNotification(link, finished())).toBe(true);
    expect(replies.skipsNotification(link, danger())).toBe(true);
    await settings({ replies: ['time_to_go', 'danger', 'printer_notifications'] });
    const adding = await space();
    expect(replies.skipsNotification(adding, finished())).toBe(false);
    expect(replies.skipsNotification(adding, danger())).toBe(true);
    await settings({ replies: ['printer_notifications'] });
    expect(replies.skipsNotification(await space(), danger())).toBe(false);
    await settings({ dayThread: 'off' });
    expect(replies.skipsNotification(await space(), finished())).toBe(false);
  });

  it('sends time to go into the thread with mentions, and leaves out what the head already says', async () => {
    const sent: Array<[string, string]> = [];
    const visits = replies.visits({
      send: async (address, text) => {
        sent.push([address, text]);
        return 'sent';
      },
      edit: async () => undefined,
      remove: async () => undefined,
    });
    const going = [[{ text: 'I’m going', data: `pb:v:g:${locationId}` }]];
    await visits.send(SPACE, 'Time to go: Tiger (1 printer)', going, true);
    expect(sent.at(-1)).toEqual([SPACE, 'Time to go: Tiger (1 printer)\n<users/1001>']);
    // A planned visit is in the head, so the thread gets no message for it.
    await expect(visits.send(SPACE, 'Visit at 10:50', [], false)).rejects.toBeInstanceOf(LeftOut);
    await visits.send(GINGER.space, 'Time to go', going, true);
    expect(sent.at(-1)).toEqual([GINGER.space, 'Time to go']);
    await settings({ replies: ['danger'] });
    await expect(visits.send(SPACE, 'Time to go', going, true)).rejects.toBeInstanceOf(LeftOut);
  });

  it('leaves a quiet trace of presence, with a name and no mention', async () => {
    const gingerChat = await links.get(GINGER.space);
    if (gingerChat === null) throw new Error('Not linked');
    await replies.noted({
      space: await space(),
      sender: gingerChat,
      parsed: { kind: 'staying', time: '20:00' },
      change: { kind: 'stay_until', until: '2026-10-26T20:00:00.000Z' },
      zone: 'UTC',
    });
    expect(latest()?.text).toBe('ginger stays until 20:00');
    expect(latest()?.thread?.name).toBe(head()?.thread?.name);
    await replies.onMyWay(await space(), gingerChat, true);
    expect(latest()?.text).toBe('ginger is going to the farm');
    await settings({ replies: ['time_to_go'] });
    const before = fake.messagesIn(SPACE).length;
    await replies.onMyWay(await space(), gingerChat, false);
    expect(fake.messagesIn(SPACE)).toHaveLength(before);
  });
});
