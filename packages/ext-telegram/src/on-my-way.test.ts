import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { buttonData, GOING, NOT_GOING, VisitReminders } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { FakeTelegram, type SentButton } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { botOutbox } from './reminders.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let reminders: VisitReminders;
const errors: unknown[] = [];
const ids: Record<string, string> = {};
const SOCKS = 901;
const MITTENS = 902;
const GROUP = -903;
const PUMPKIN = 904;
const MIN = 60_000;
/** How the answer routes fail for the bot: not at all, not reachable, or the chat not linked. */
let onMyWayFails: 'unreachable' | 'not_linked' | null = null;

/** The farm's only location; the buttons carry its id. */
let farmId = '';
const going = (): SentButton[] => [{ text: 'I’m going', data: buttonData(GOING, farmId) }];
const goingUk = (): SentButton[] => [{ text: 'Я йду', data: buttonData(GOING, farmId) }];
const notGoing = (): SentButton[] => [{ text: 'Not going', data: buttonData(NOT_GOING, farmId) }];
const pressGoing = () => buttonData(GOING, farmId);
const pressNotGoing = () => buttonData(NOT_GOING, farmId);

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer that points nowhere and waits for a check from now on. */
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

/** The new messages that tell a chat someone is on the way, apart from the reminders. */
const ON_THE_WAY = /no need to go\.$|йти не треба\.$/;
const onTheWay = (chatId: number) =>
  telegram.sent.filter((m) => m.chatId === chatId && ON_THE_WAY.test(m.text)).map((m) => m.text);
const sentTo = (chatId: number) =>
  telegram.sent.filter((m) => m.chatId === chatId && !ON_THE_WAY.test(m.text));
const lastSent = (chatId: number) => sentTo(chatId).at(-1);
/** The message as the chat sees it now: the last text and buttons sent or edited into it. */
function shown(chatId: number) {
  const message = lastSent(chatId);
  if (message === undefined) return undefined;
  const edit = telegram.edits
    .filter((e) => e.chatId === chatId && e.messageId === message.messageId)
    .at(-1);
  return { text: edit?.text ?? message.text, buttons: edit?.buttons ?? message.buttons };
}

/** Presses a button and waits for the bot's answer and for the reminders it then edits. */
async function press(
  chatId: number,
  data: string,
  options: { chatType?: 'private' | 'group'; fromId?: number } = {},
): Promise<{ text: string | null; alert: boolean }> {
  const message = lastSent(chatId);
  const id = telegram.press(chatId, message?.messageId ?? 1, data, options);
  await waitFor(() => telegram.answers.some((a) => a.id === id), `an answer to ${data}`);
  // The bot polls the reminders once it has answered; one more poll waits for that one.
  await reminders.refresh();
  const answer = telegram.answers.find((a) => a.id === id);
  return { text: answer?.text ?? null, alert: answer?.alert ?? false };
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

beforeAll(async () => {
  t = await createTestApp();
  farmId = (await t.locations.default()).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const socksUser = await t.createUser('socks', 'meow-meow', ['operator']);
  const mittensUser = await t.createUser('mittens', 'mrrp-mrrp', ['operator']);
  await t.createUser('pumpkin', 'prrr-prrr', ['viewer']);
  // Socks and mittens are on shift all Monday (the clock stands on a Monday, the zone is UTC): a
  // private chat is reminded only for the people on shift; the group chat whoever is.
  await t.schedules.setPersonSchedule(
    socksUser.id,
    farmId,
    [{ day: 1, from: '00:00', to: '23:59' }],
    t.clock.now(),
  );
  await t.schedules.setPersonSchedule(
    mittensUser.id,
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
  const mittens = await t.login('mittens', 'mrrp-mrrp');
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: mittens },
    payload: { language: 'uk' },
  });
  await link(socks, SOCKS, 'private', token);
  await link(mittens, MITTENS, 'private', token);
  await link(socks, GROUP, 'group', token);
  await link(await t.login('pumpkin', 'prrr-prrr'), PUMPKIN, 'private', token);

  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, {
    token,
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (onMyWayFails !== null && new URL(request.url).pathname.endsWith('/on-my-way')) {
        if (onMyWayFails === 'unreachable') throw new TypeError('fetch failed');
        return Response.json({ error: 'No private chat', code: 'link_not_found' }, { status: 404 });
      }
      return fetch(request);
    },
  });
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
  // Nothing is due yet, so nothing counts as already sent.
  await reminders.refresh();
  await waitingPrinter('Tiger');
  await reminders.refresh();
});

afterAll(async () => {
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('"I’m going" on visit reminders', () => {
  it('puts the button on reminders of people who can clear plates, and in groups', () => {
    expect(shown(SOCKS)).toEqual({
      text: 'Time to go to the farm: Tiger (1 printer)',
      buttons: going(),
    });
    expect(shown(MITTENS)).toEqual({
      text: 'Пора йти на ферму: Tiger (1 принтер)',
      buttons: goingUk(),
    });
    expect(shown(GROUP)?.buttons).toEqual(going());
    // Pumpkin cannot clear plates, so is never on shift: their private chat is not reminded.
    expect(shown(PUMPKIN)).toBeUndefined();
  });

  it('tells everyone else who is on the way, in each chat’s language', async () => {
    const answer = await press(SOCKS, pressGoing());
    expect(answer.text).toBe('Everyone else now sees that you are on your way.');
    expect(shown(SOCKS)).toEqual({
      text:
        'Time to go to the farm: Tiger (1 printer)\n\nYou are on your way. If nobody confirms a ' +
        'check or clears a plate by 03:30, everyone is reminded again.',
      buttons: notGoing(),
    });
    expect(shown(MITTENS)).toEqual({
      text: 'Пора йти на ферму: Tiger (1 принтер)\n\nsocks уже в дорозі (з 03:00).',
      buttons: [],
    });
    expect(shown(GROUP)).toEqual({
      text: 'Time to go to the farm: Tiger (1 printer)\n\nsocks is on the way (since 03:00).',
      buttons: [],
    });
    expect(shown(PUMPKIN)).toBeUndefined();
  });

  it('sends everyone else a new message that someone is on the way, once', async () => {
    expect(onTheWay(MITTENS)).toEqual(['socks уже в дорозі (з 03:00), йти не треба.']);
    expect(onTheWay(GROUP)).toEqual(['socks is on the way (since 03:00), no need to go.']);
    // The person on the way, and a chat that was not reminded, get none.
    expect(onTheWay(SOCKS)).toEqual([]);
    expect(onTheWay(PUMPKIN)).toEqual([]);
    await reminders.refresh();
    expect(onTheWay(MITTENS)).toHaveLength(1);
  });

  it('names a printer that joins the same visit in every reminder, without a new message', async () => {
    t.clock.advance(MIN);
    await waitingPrinter('Luna');
    const before = telegram.sent.length;
    await reminders.refresh();
    expect(telegram.sent.slice(before)).toEqual([]);
    expect(shown(SOCKS)?.text).toMatch(
      /^Time to go to the farm: Tiger, Luna \(2 printers\)\n\nYou are on your way/,
    );
    expect(shown(MITTENS)?.text).toBe(
      'Пора йти на ферму: Tiger, Luna (2 принтери)\n\nsocks уже в дорозі (з 03:00).',
    );
    expect(shown(GROUP)?.text).toMatch(/^Time to go to the farm: Tiger, Luna \(2 printers\)/);
  });

  it('lets someone in a group take over, as the person who pressed', async () => {
    const answer = await press(GROUP, pressGoing(), { chatType: 'group', fromId: MITTENS });
    expect(answer.text).toBe('Усі інші тепер бачать, що ви в дорозі.');
    expect(shown(MITTENS)?.buttons).toEqual([
      { text: 'Не йду', data: buttonData(NOT_GOING, farmId) },
    ]);
    expect(shown(SOCKS)).toMatchObject({ buttons: [] });
    expect(shown(SOCKS)?.text).toContain('mittens is on the way (since 03:01).');
    expect(shown(GROUP)?.text).toContain('mittens is on the way (since 03:01).');
  });

  it('asks a group member without a linked chat of their own to link one first', async () => {
    const answer = await press(GROUP, pressGoing(), { chatType: 'group', fromId: 555 });
    expect(answer).toEqual({
      text: 'Link your own chat with this bot first, then press the button again.',
      alert: true,
    });
    expect(shown(GROUP)?.text).toContain('mittens is on the way');
  });

  it('ignores presses from chats that are not linked', async () => {
    const edits = telegram.edits.length;
    const answer = await press(999, pressGoing());
    expect(answer).toEqual({ text: null, alert: false });
    expect(telegram.edits).toHaveLength(edits);
  });

  it('answers when plastic-barrel cannot be reached, or no longer knows the chat', async () => {
    onMyWayFails = 'unreachable';
    try {
      expect((await press(SOCKS, pressGoing())).text).toBe(
        'plastic-barrel did not answer. Try again later.',
      );
      onMyWayFails = 'not_linked';
      expect((await press(SOCKS, pressGoing())).text).toBe(
        'This chat is no longer linked. Link it again in plastic-barrel.',
      );
    } finally {
      onMyWayFails = null;
    }
    errors.length = 0;
  });

  it('tells a person who cannot clear plates that they cannot answer', async () => {
    const answer = await press(PUMPKIN, pressGoing());
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
  });

  it('reminds everyone again when the person on the way takes it back', async () => {
    // A cancel right after answering reminds nobody, so this one comes a little later.
    t.clock.advance(2 * MIN);
    const before = telegram.sent.length;
    const answer = await press(MITTENS, pressNotGoing());
    expect(answer.text).toBe('Скасовано. Нагадування отримають усі знову.');
    expect(
      telegram.sent
        .slice(before)
        .map((m) => m.chatId)
        .sort(),
    ).toEqual([SOCKS, MITTENS, GROUP].sort());
    expect(shown(SOCKS)).toEqual({
      text: 'Time to go to the farm: Tiger, Luna (2 printers)',
      buttons: going(),
    });
  });

  it('reminds everyone again when the person on the way does not come in time', async () => {
    await press(SOCKS, pressGoing());
    const old = lastSent(MITTENS);
    t.clock.advance(30 * MIN);
    await t.farm.expireOnMyWay();
    const before = telegram.sent.length;
    await reminders.refresh();
    expect(telegram.sent.slice(before)).toHaveLength(3);
    // The reminder they had says nothing about anyone on the way any more.
    const edited = telegram.edits.filter((e) => e.messageId === old?.messageId).at(-1);
    expect(edited).toMatchObject({
      text: 'Пора йти на ферму: Tiger, Luna (2 принтери)',
      buttons: [],
    });
  });

  it('stops editing a reminder that was deleted', async () => {
    const gone = lastSent(MITTENS)?.messageId ?? 0;
    telegram.uneditable.set(gone, 'Bad Request: message to edit not found');
    await press(SOCKS, pressGoing());
    await press(SOCKS, pressNotGoing());
    await reminders.refresh();
    expect(telegram.failedEdits.filter((e) => e.messageId === gone)).toHaveLength(1);
  });

  it('takes the buttons off once the printers are seen to', async () => {
    await t.farm.clearNeedsCheck([ids.Tiger as string, ids.Luna as string], {
      userId: null,
      via: 'web',
    });
    await reminders.refresh();
    // Mittens' reminder was deleted above, so the bot no longer edits it.
    for (const chat of [SOCKS, GROUP]) expect(shown(chat)?.buttons).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('puts nobody on the way from an old button when no visit is due', async () => {
    // A bot that restarted forgets which buttons it took off, so an old one can still be pressed;
    // one from before locations carries no location, which the core takes for the only one.
    expect((await press(SOCKS, GOING)).text).toBe('The farm needs no visit right now.');
    expect((await press(MITTENS, GOING)).text).toBe('Зараз на ферму йти не потрібно.');
    expect(t.farm.onMyWay()).toBeNull();
  });
});
