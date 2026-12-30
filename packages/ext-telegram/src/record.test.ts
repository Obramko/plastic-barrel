import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { type FarmEvent, Notifier, pressAction } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { ChannelRecord } from './record.ts';

let t: TestApp;
let telegram: FakeTelegram;
let client: ReturnType<typeof createPlasticBarrelClient>;
let api: Bot['api'];
let bot: Bot;
let annId: string;
let farmId: string;
const ANN = 901;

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

/** A stored notification about Mittens, as the event stream would bring it. */
async function notice(kind = 'print_failed'): Promise<FarmEvent> {
  const stored = await t.notifications.add({
    kind,
    printerId: null,
    printerName: 'Mittens',
    reason: null,
    hold: null,
    bed: null,
    upload: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    privateChatIds: null,
    createdAt: t.clock.now(),
  });
  return {
    id: stored.id,
    kind,
    printerId: null,
    printerName: 'Mittens',
    createdAt: stored.createdAt.toISOString(),
  };
}

function notifier(record: ChannelRecord, errors: unknown[] = []): Notifier {
  return new Notifier({
    links: new LinkCache(client, 0),
    send: (address, text) => api.sendMessage(address, text),
    edit: (address, messageId, text) => api.editMessageText(address, messageId, text),
    record,
    onError: (error) => errors.push(error),
  });
}

const messagesTo = (address: string) =>
  t.database.db
    .selectFrom('channel_messages')
    .selectAll()
    .where('address', '=', address)
    .orderBy('sent_at')
    .orderBy('id')
    .execute();

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  for (let waited = 0; !(await check()); waited += 20) {
    if (waited > timeoutMs) throw new Error('condition never became true');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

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
  telegram = await FakeTelegram.start();
  api = new Bot('123:test', { client: { apiRoot: telegram.apiRoot } }).api;
  annId = (await t.createUser('ann', 'meow-meow', ['operator'])).id;
  const ann = await t.login('ann', 'meow-meow');
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: ann },
    payload: { notificationGroupS: 0, closedMessages: 'mark' },
  });
  await link(ann, ANN, 'private');
  farmId = (await t.locations.default()).id;
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links: new LinkCache(client, 0),
    record: new ChannelRecord({ client }),
  });
  void bot.start();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('the record of what the bot sends', () => {
  it('a notification message is recorded with its notification ids, and an edit is reported', async () => {
    const record = new ChannelRecord({ client });
    const n = notifier(record);
    const failed = await notice();
    await n.push(failed);
    await n.stop();
    await record.whenIdle();
    const [row] = (await messagesTo(String(ANN))).filter((m) =>
      m.notification_ids.includes(failed.id),
    );
    expect(row).toMatchObject({
      channel: 'telegram',
      chat_kind: 'private',
      user_id: annId,
      shelf: 'now',
      state: null,
      rang: true,
      edited_at: null,
    });
    const sent = telegram.sent.findLast((m) => m.chatId === ANN);
    expect(row?.ref).toBe(String(sent?.messageId));

    await n.close(failed.id, 'checked');
    await record.whenIdle();
    const [edited] = (await messagesTo(String(ANN))).filter((m) => m.id === row?.id);
    expect(edited?.edited_at).not.toBeNull();
  });

  it('a finished print is on the visit shelf until the routes land', async () => {
    const record = new ChannelRecord({ client });
    const n = notifier(record);
    const finished = await notice('print_finished');
    await n.push(finished);
    await n.stop();
    await record.whenIdle();
    const rows = await messagesTo(String(ANN));
    expect(rows.find((m) => m.notification_ids.includes(finished.id))?.shelf).toBe('visit');
  });

  it('a message quiet hours silenced is recorded as not rung', async () => {
    const record = new ChannelRecord({ client, silenced: () => true });
    const n = notifier(record);
    const finished = await notice('print_finished');
    await n.push(finished);
    await n.stop();
    await record.whenIdle();
    const rows = await messagesTo(String(ANN));
    expect(rows.find((m) => m.notification_ids.includes(finished.id))?.rang).toBe(false);
  });

  it('the record being down does not stop a message', async () => {
    const errors: unknown[] = [];
    const down = new ChannelRecord({
      client: createPlasticBarrelClient('http://127.0.0.1:9', { token: 'nobody' }),
      onError: (error) => errors.push(error),
    });
    const n = notifier(down);
    const before = telegram.sent.length;
    await n.push(await notice());
    await n.stop();
    await down.whenIdle();
    expect(telegram.sent.slice(before).filter((m) => m.chatId === ANN)).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('after a restart a mark still edits the message sent before it', async () => {
    const before = new ChannelRecord({ client });
    const failed = await notice();
    const first = notifier(before);
    await first.push(failed);
    await first.stop();
    await before.whenIdle();
    const sent = telegram.sent.findLast((m) => m.chatId === ANN);

    // A new process: it knows nothing but what the record and the farm say.
    const record = new ChannelRecord({ client });
    const again = notifier(record);
    const { data: recent } = await client.GET('/api/notifications', {
      params: { query: { limit: 500 } },
    });
    await again.restore(await record.editable(), recent ?? []);
    await again.close(failed.id, 'checked');
    await record.whenIdle();

    const edit = telegram.edits.findLast(
      (e) => e.chatId === ANN && e.messageId === sent?.messageId,
    );
    expect(edit?.text).toMatch(/^Mittens.*✓/);
  });
});

describe('the record of presses and replies', () => {
  it('a press of I’m going is recorded with the person and the message', async () => {
    const id = telegram.press(ANN, 4242, `on_my_way:${farmId}`);
    await until(() => telegram.handled(id));
    await until(async () => {
      const presses = await t.database.db.selectFrom('channel_presses').selectAll().execute();
      return presses.some((press) => press.action === 'on_my_way');
    });
    const [press] = await t.database.db
      .selectFrom('channel_presses')
      .selectAll()
      .where('action', '=', 'on_my_way')
      .execute();
    expect(press).toMatchObject({ address: String(ANN), user_id: annId, message_id: null });
  });

  it('an explanation of a stop is recorded as a reply', async () => {
    const { id: noticeId } = await t.notifications.add({
      kind: 'needs_check',
      printerId: null,
      printerName: 'Mittens',
      reason: 'klipper_error',
      detail: "Lost communication with MCU 'mcu'",
      createdAt: t.clock.now(),
    });
    const before = telegram.sent.length;
    const id = telegram.press(ANN, 4242, `pb:ex:${noticeId}`);
    await until(() => telegram.handled(id));
    const answer = telegram.sent.slice(before).find((m) => m.chatId === ANN);
    expect(answer?.text).toContain('Mittens: The printer lost contact with its control board.');
    await until(async () =>
      (await messagesTo(String(ANN))).some((m) => m.ref === String(answer?.messageId)),
    );
    const row = (await messagesTo(String(ANN))).find((m) => m.ref === String(answer?.messageId));
    expect(row?.shelf).toBe('reply');
  });

  it('an answer to a command is recorded as a reply', async () => {
    const before = telegram.sent.length;
    telegram.say(ANN, '/help');
    await until(() => telegram.sent.slice(before).some((m) => m.chatId === ANN));
    const answer = telegram.sent.slice(before).find((m) => m.chatId === ANN);
    await until(async () =>
      (await messagesTo(String(ANN))).some((m) => m.ref === String(answer?.messageId)),
    );
    const row = (await messagesTo(String(ANN))).find((m) => m.ref === String(answer?.messageId));
    expect(row).toMatchObject({ shelf: 'reply', rang: true, notification_ids: [] });
  });

  it('names each button’s action', () => {
    expect(pressAction(`on_my_way:${farmId}`)).toBe('on_my_way');
    expect(pressAction(`on_my_way_cancel:${farmId}`)).toBe('on_my_way_cancel');
    expect(pressAction('on_my_way')).toBe('on_my_way');
    expect(pressAction('pb:r:00000000-0000-4000-8000-000000000001')).toBe('clear_repeat');
    expect(pressAction('pb:sp:00000000-0000-4000-8000-000000000001')).toBe('spool_replaced');
    expect(pressAction('pb:cs:00000000-0000-4000-8000-000000000001:o')).toBe('confirm_start');
    expect(pressAction('pb:ex:00000000-0000-4000-8000-000000000001')).toBe('explain');
    expect(pressAction('pp:2')).toBe('presence_option');
    const visit = (letter: string) => pressAction(`pb:v:${letter}:${farmId}`);
    expect(['g', 'n', 'p', 'w', 'd'].map(visit)).toEqual([
      'going',
      'not_going',
      'postpone',
      'going_now',
      'decline',
    ]);
    expect(visit('z')).toBe('unknown');
  });
});
