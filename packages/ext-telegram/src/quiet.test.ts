import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { type FarmEvent, Notifier } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { notifierOutbox } from './clear-buttons.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { QuietSends } from './quiet.ts';

let t: TestApp;
let telegram: FakeTelegram;
let client: ReturnType<typeof createPlasticBarrelClient>;
let links: LinkCache;
let quiet: QuietSends;
let api: Bot['api'];
let bot: Bot;
const errors: unknown[] = [];

// Ann is quiet now and lets danger ring; Cleo is quiet and does not; Bob is never quiet.
const ANN = 2001;
const BOB = 2002;
const CLEO = 2003;
const GROUP = -2004;

async function put(cookie: string, url: string, payload: object) {
  const response = await t.app.inject({
    method: 'PUT',
    url,
    cookies: { pb_session: cookie },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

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

/** The last message sent to a chat. */
const lastTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId).at(-1);

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  for (let waited = 0; !check(); waited += 20) {
    if (waited > timeoutMs) throw new Error('condition never became true');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Says something in a chat and returns the bot's reply. */
async function say(chatId: number, text: string, chatType: 'private' | 'group' = 'private') {
  const before = telegram.sent.length;
  telegram.say(chatId, text, 'en', chatType);
  await until(() => telegram.sent.slice(before).some((m) => m.chatId === chatId));
  const reply = telegram.sent.slice(before).find((m) => m.chatId === chatId);
  if (reply === undefined) throw new Error('no reply');
  return reply;
}

function warning(printerName: string, reason: string): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind: 'printer_warning',
    reason,
    printerId: null,
    printerName,
    createdAt: '2026-10-26T03:00:00.000Z',
  };
}

let token: string;
const DOT = 5104;

beforeAll(async () => {
  t = await createTestApp();
  // The clock stands at Monday 2026-10-26T03:00:00Z; everyone reads time in UTC.
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('ann', 'meow-meow', ['operator']);
  await t.createUser('bob', 'meow-meow', ['operator']);
  await t.createUser('cleo', 'meow-meow', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  token = created.json().token as string;
  const ann = await t.login('ann', 'meow-meow');
  const cleo = await t.login('cleo', 'meow-meow');
  const night = [{ day: 1, from: '02:00', to: '07:00' }];
  await put(ann, '/api/me/quiet-hours', { weekly: night, dangerRings: true });
  await put(cleo, '/api/me/quiet-hours', { weekly: night, dangerRings: false });
  await link(ann, ANN, 'private', token);
  await link(await t.login('bob', 'meow-meow'), BOB, 'private', token);
  await link(cleo, CLEO, 'private', token);
  await link(ann, GROUP, 'group', token);
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  telegram = await FakeTelegram.start();
  links = new LinkCache(client, 0);
  quiet = new QuietSends(links, t.clock);
  api = new Bot('123:test', { client: { apiRoot: telegram.apiRoot } }).api;
  api.config.use(quiet.transformer());
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links,
    clock: t.clock,
    quiet,
    onError: (error) => errors.push(error),
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('quiet hours in Telegram (spec 4.8.3a)', () => {
  it('writes to a private chat in quiet hours without a sound', async () => {
    const toAnn = await api.sendMessage(ANN, 'Mittens: print finished');
    await api.sendMessage(BOB, 'Mittens: print finished');
    expect(lastTo(ANN)?.silent).toBe(true);
    expect(lastTo(BOB)?.silent).toBe(false);
    expect(quiet.wasSilent(String(ANN), toAnn.message_id)).toBe(true);
  });

  it('leaves group chats alone', async () => {
    await api.sendMessage(GROUP, 'Mittens: print finished');
    expect(lastTo(GROUP)?.silent).toBe(false);
  });

  it('keeps a sender’s own choice', async () => {
    const sent = await api.sendMessage(ANN, 'Tiger: heaters left on', {
      disable_notification: false,
    });
    expect(lastTo(ANN)?.silent).toBe(false);
    expect(quiet.wasSilent(String(ANN), sent.message_id)).toBe(false);
  });

  it('rings for danger to the hardware unless the person turned it off', async () => {
    const n = new Notifier({ links, ...notifierOutbox(api), onError: (e) => errors.push(e) });
    await n.push(warning('Mittens', 'driver_overheating'));
    await n.stop();
    expect(lastTo(ANN)).toMatchObject({ silent: false });
    expect(lastTo(CLEO)).toMatchObject({ silent: true });
    expect(lastTo(BOB)).toMatchObject({ silent: false });

    const quietOne = new Notifier({ links, ...notifierOutbox(api) });
    await quietOne.push(warning('Mittens', 'bed_out_of_level'));
    await quietOne.stop();
    expect(lastTo(ANN)).toMatchObject({ silent: true });
  });

  it('shows the state with /quiet and answers with a sound', async () => {
    const reply = await say(ANN, '/quiet');
    expect(reply.silent).toBe(false);
    expect(reply.text).toBe(
      'Quiet until 07:00: messages come without a sound. Warnings about danger to the hardware still ring.',
    );
    expect(reply.buttons.map((button) => button.text)).toEqual([
      '1 hour',
      '3 hours',
      'Until morning',
    ]);
  });

  it('sets "do not disturb" from a button and turns the sound back on', async () => {
    const reply = await say(BOB, '/quiet');
    expect(reply.text).toBe('Not quiet now: messages come with a sound.');
    const hour = reply.buttons.find((button) => button.text === '1 hour');
    telegram.press(BOB, reply.messageId, hour?.data ?? '');
    await until(() => telegram.edits.some((m) => m.chatId === BOB));
    const edited = telegram.edits.filter((m) => m.chatId === BOB).at(-1);
    expect(edited?.text).toBe(
      'Quiet until 04:00: messages come without a sound. Warnings about danger to the hardware still ring.',
    );
    expect(edited?.buttons.map((button) => button.text)).toEqual([
      '1 hour',
      '3 hours',
      'Until morning',
      'Turn the sound back on',
    ]);
    expect(
      (
        await client.GET('/api/channel-links/{channel}/{address}/quiet-until', {
          params: { path: { channel: 'telegram', address: String(BOB) } },
        })
      ).data?.until,
    ).toBe('2026-10-26T04:00:00.000Z');

    const off = edited?.buttons.find((button) => button.text === 'Turn the sound back on');
    const count = telegram.edits.length;
    telegram.press(BOB, reply.messageId, off?.data ?? '');
    await until(() => telegram.edits.length > count);
    expect(telegram.edits.at(-1)?.text).toBe('Not quiet now: messages come with a sound.');
  });

  it('says in a group that quiet hours are personal', async () => {
    const reply = await say(GROUP, '/quiet', 'group');
    expect(reply.text).toBe('Quiet hours are personal. Send /quiet in your own chat with me.');
    expect(errors).toEqual([]);
  });

  it('follows what each shelf does inside quiet hours (release spec 5.5)', async () => {
    await t.createUser('dot', 'meow-meow', ['operator']);
    const dot = await t.login('dot', 'meow-meow');
    await put(dot, '/api/me/quiet-hours', {
      weekly: [{ day: 1, from: '02:00', to: '07:00' }],
      dangerRings: true,
      modes: { now: 'as_day', visit: 'silent', dispatcher: 'report' },
    });
    await link(dot, DOT, 'private', token);
    const before = telegram.sent.filter((m) => m.chatId === DOT).length;
    const n = new Notifier({ links, clock: t.clock, ...notifierOutbox(api) });
    await n.push({ ...warning('Tiger', 'x'), kind: 'print_failed', reason: null, shelf: 'now' });
    // Into the report: nothing now.
    await n.push({
      ...warning('Tiger', 'x'),
      kind: 'printer_offline',
      reason: null,
      shelf: 'dispatcher',
    });
    await n.stop();
    const toDot = telegram.sent.filter((m) => m.chatId === DOT).slice(before);
    expect(toDot).toHaveLength(1);
    expect(toDot[0]).toMatchObject({ silent: false });
  });

  it('writes to a group in its own quiet hours without a sound', async () => {
    const ann = await t.login('ann', 'meow-meow');
    await put(ann, `/api/channel-links/telegram/${GROUP}/settings`, {
      quiet: {
        weekly: [{ day: 1, from: '02:00', to: '07:00' }],
        dangerRings: true,
        modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
        evening: false,
        morning: true,
      },
    });
    const n = new Notifier({ links, clock: t.clock, ...notifierOutbox(api) });
    await n.push({ ...warning('Tiger', 'x'), kind: 'print_failed', reason: null, shelf: 'now' });
    await n.stop();
    expect(lastTo(GROUP)).toMatchObject({ silent: true });
    const danger = new Notifier({ links, clock: t.clock, ...notifierOutbox(api) });
    await danger.push({ ...warning('Tiger', 'driver_overheating'), shelf: 'now' });
    await danger.stop();
    expect(lastTo(GROUP)).toMatchObject({ silent: false });
  });
});
