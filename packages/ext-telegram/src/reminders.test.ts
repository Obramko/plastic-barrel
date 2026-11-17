import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { text, VisitReminders } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { ChannelRecord } from './record.ts';
import { botOutbox } from './reminders.ts';

let t: TestApp;
let telegram: FakeTelegram;
let client: ReturnType<typeof createPlasticBarrelClient>;
let api: Bot['api'];
let record: ChannelRecord;
const recordErrors: unknown[] = [];
const ids: Record<string, string> = {};
const PRIVATE = 801;
const GROUP = -802;
const MIN = 60_000;

/**
 * Adds a printer that needs a check from now on. It points nowhere, so it stays offline and keeps
 * waiting for a person until someone confirms the check.
 */
async function waitingPrinter(name: string): Promise<void> {
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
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

async function link(cookie: string, chatId: number, chatKind: 'private' | 'group'): Promise<void> {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  await client.POST('/api/channel-links/redeem', {
    body: {
      channel: 'telegram',
      address: String(chatId),
      code: code.json().code,
      chatKind,
      // The bot records whose a private chat is, as Telegram's user id.
      ...(chatKind === 'private' ? { actor: String(chatId) } : {}),
    },
  });
}

function reminders(): VisitReminders {
  return new VisitReminders({
    client,
    links: new LinkCache(client, 0),
    ...botOutbox(api),
    record,
    onError: (error) => {
      throw error;
    },
  });
}

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const admin = await t.login('whiskers', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token: token.json().token });
  record = new ChannelRecord({ client, onError: (error) => recordErrors.push(error) });
  telegram = await FakeTelegram.start();
  api = new Bot('123:test', { client: { apiRoot: telegram.apiRoot } }).api;

  // Socks reads Ukrainian and wants to be called at most every 30 minutes; the farm calls at once.
  const socksUser = await t.createUser('socks', 'meow-meow', ['operator']);
  const socks = await t.login('socks', 'meow-meow');
  // Socks is on shift all Monday (the clock stands on a Monday, the zone is UTC): a private chat is
  // reminded only for the people on shift; the group chat whoever is.
  await t.schedules.setPersonSchedule(
    socksUser.id,
    (await t.locations.default()).id,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: socks },
    payload: { language: 'uk', visitIntervalMin: 30 },
  });
  await link(socks, PRIVATE, 'private');
  await link(socks, GROUP, 'group');

  // The last visit: a check confirmed at 03:00.
  await waitingPrinter('Mittens');
  await t.farm.clearNeedsCheck([ids.Mittens as string], { userId: null, via: 'web' });
});

afterAll(async () => {
  await record?.whenIdle();
  expect(recordErrors).toEqual([]);
  await telegram?.stop();
  await t?.close();
});

describe('VisitReminders', () => {
  let sender: VisitReminders;
  beforeAll(() => {
    sender = reminders();
  });

  it('reminds each chat once at its should-go time, with its own settings', async () => {
    await sender.poll();
    t.clock.advance(MIN);
    for (const name of ['Tiger', 'Luna', 'Nala']) await waitingPrinter(name);

    // 03:01: the farm calls at once, so the group hears; Socks waits for the interval.
    await sender.poll();
    await sender.poll();
    expect(sentTo(GROUP).map((m) => m.text)).toEqual([
      'Time to go to the farm: Tiger, Luna, Nala (3 printers)',
    ]);
    expect(sentTo(PRIVATE)).toEqual([]);

    t.clock.advance(28 * MIN);
    await sender.poll();
    expect(sentTo(PRIVATE)).toEqual([]);

    // 03:30, half an hour after the last visit.
    t.clock.advance(MIN);
    await sender.poll();
    await sender.poll();
    expect(sentTo(PRIVATE).map((m) => m.text)).toEqual([
      'Пора йти на ферму: Tiger, Luna, Nala (3 принтери)',
    ]);
    expect(sentTo(GROUP)).toHaveLength(1);
  });

  it('a reminder is recorded as a visit that is time to go, and it rang', async () => {
    await record.whenIdle();
    const [sent] = sentTo(GROUP);
    const row = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('address', '=', String(GROUP))
      .where('ref', '=', String(sent?.messageId))
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      chat_kind: 'group',
      user_id: null,
      shelf: 'visit',
      state: 'time_to_go',
      location_id: (await t.locations.default()).id,
      rang: true,
    });
    expect([...row.printer_ids].sort()).toEqual(
      ['Tiger', 'Luna', 'Nala'].map((name) => ids[name]).sort(),
    );
  });

  it('sends nothing for printers seen to before the should-go time', async () => {
    // 03:30: Socks confirms the three checks, then Oreo needs one from 03:31.
    await t.farm.clearNeedsCheck(
      ['Tiger', 'Luna', 'Nala'].map((name) => ids[name] as string),
      { userId: null, via: 'web' },
    );
    t.clock.advance(MIN);
    await waitingPrinter('Oreo');
    await sender.poll();
    expect(sentTo(GROUP).at(-1)?.text).toBe('Time to go to the farm: Oreo (1 printer)');

    // Socks is called at 04:00, but Oreo is checked at 03:45.
    t.clock.advance(14 * MIN);
    await t.farm.clearNeedsCheck([ids.Oreo as string], { userId: null, via: 'web' });
    t.clock.advance(15 * MIN);
    await sender.poll();
    expect(sentTo(PRIVATE)).toHaveLength(1);
  });

  it('does not repeat a reminder that was due before it started', async () => {
    await waitingPrinter('Ginger');
    const before = telegram.sent.length;
    await reminders().poll();
    expect(telegram.sent).toHaveLength(before);
    // The one that was running sends it.
    await sender.poll();
    expect(sentTo(GROUP).at(-1)?.text).toBe('Time to go to the farm: Ginger (1 printer)');
  });

  it('neither sends nor edits a reminder in a chat with notifications off', async () => {
    await t.channels.setNotify('telegram', String(GROUP), false);
    const sent = sentTo(GROUP).length;
    const edited = telegram.edits.length;
    await waitingPrinter('Pumpkin');
    await sender.poll();
    expect(sentTo(GROUP)).toHaveLength(sent);
    expect(telegram.edits.filter((edit) => edit.chatId === GROUP)).toHaveLength(
      telegram.edits.slice(0, edited).filter((edit) => edit.chatId === GROUP).length,
    );
    // Back on, the reminder the chat has names the printer that came meanwhile.
    await t.channels.setNotify('telegram', String(GROUP), true);
    await sender.poll();
    expect(telegram.edits.filter((edit) => edit.chatId === GROUP).at(-1)?.text).toBe(
      'Time to go to the farm: Ginger, Pumpkin (2 printers)',
    );
  });
});

describe('the reminder text', () => {
  it.each([
    [1, '1 принтер'],
    [2, '2 принтери'],
    [5, '5 принтерів'],
    [11, '11 принтерів'],
    [21, '21 принтер'],
    [24, '24 принтери'],
  ])('counts %i printers with the Ukrainian plural', (count, printers) => {
    const names = Array.from({ length: count }, (_, i) => `Kitten ${i + 1}`);
    expect(text('uk').visitReminder(names)).toBe(
      `Пора йти на ферму: ${names.join(', ')} (${printers})`,
    );
  });
});

describe('the reminder text with locations', () => {
  it('with one location the bot says no location name', () => {
    expect(text('en').visitReminder(['Luna'])).toBe('Time to go to the farm: Luna (1 printer)');
    expect(text('en').visitReminder(['Luna'], null)).toBe(
      'Time to go to the farm: Luna (1 printer)',
    );
    expect(text('uk').visitReminder(['Luna'], null)).toBe('Пора йти на ферму: Luna (1 принтер)');
  });

  it('names the location when the farm has several', () => {
    expect(text('en').visitReminder(['Smokey'], 'Home')).toBe(
      'Time to go to the farm (Home): Smokey (1 printer)',
    );
    expect(text('uk').visitReminder(['Smokey'], 'Home')).toBe(
      'Пора йти на ферму (Home): Smokey (1 принтер)',
    );
  });
});
