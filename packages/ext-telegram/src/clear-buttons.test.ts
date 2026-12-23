import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import {
  askStopButtonData,
  autoButtonData,
  bedEmptyButtonData,
  type ControlHost,
  clearButtonData,
  detailsButtonData,
  detailsRunOf,
  EventsClient,
  explainButtonData,
  type FarmEvent,
  Notifier,
  repairButtonData,
  spoolButtonData,
  spoolKeptButtonData,
  stepButtonData,
  stepperButtonData,
  switchOffButtonData,
  typeButtonData,
  waitingRunsOf,
} from '@plastic-barrel/channel-kit';
import { rectangleBed } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { bedPictureOutbox, notifierOutbox } from './clear-buttons.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let notifier: Notifier;
let events: EventsClient;
let host: ControlHost;
/** A notifier that remembers nothing yet; `farmStartsNext` names the printers the farm starts next. */
let makeNotifier: (farmStartsNext?: () => Promise<ReadonlySet<string>>) => Notifier;
/** The bot's clock, which a test moves to let a stepper's hour pass. */
let botNow = new Date('2026-11-08T10:00:00Z');
const errors: unknown[] = [];
/** The farm's pictures of beds, by their path. */
const pictures = new Map<string, Uint8Array>();
/** Whether the farm answers questions about its printers. */
let asksAi = false;
const WEB = 'https://farm.example.cat';

/** Private chats are the Telegram user ids of their people, so a group press names its sender. */
const SOCKS = 801;
const LUNA = 802;
const TIGER = 803;
const PUMPKIN = 804;
const GROUP = -805;
const STRANGER = 999;
/** A private chat whose address is not its person's Telegram id; the link records the id instead. */
const GINGER_CHAT = 806;
const GINGER = 1806;
const userIds: Record<string, string> = {};

const sentTo = (chatId: number) => telegram.sent.filter((m) => m.chatId === chatId);
const lastSent = (chatId: number) => sentTo(chatId).at(-1);

/** The message as the chat shows it now: its text and rows after the last edit. */
function shown(chatId: number, message = lastSent(chatId)) {
  if (message === undefined) throw new Error('Nothing was sent');
  const edit = telegram.edits
    .filter((e) => e.chatId === chatId && e.messageId === message.messageId)
    .at(-1);
  return { text: edit?.text ?? message.text, rows: edit?.rows ?? message.rows };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Printer names are unique on a farm, so every test gets cats of its own. */
const CATS = ['Mittens', 'Whiskers', 'Luna', 'Socks', 'Tiger', 'Pumpkin', 'Biscuit', 'Nala'];
let nextCat = 0;
const cat = () => {
  const name = CATS[nextCat % CATS.length] ?? 'Cat';
  nextCat += 1;
  return nextCat > CATS.length ? `${name} ${Math.floor(nextCat / CATS.length)}` : name;
};

/** Sends whatever the notifier still collects until `check` holds. */
async function flushUntil(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await notifier.stop();
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Presses a button under the last message of a chat and waits for the bot's answer. */
async function press(
  chatId: number,
  data: string,
  options: {
    chatType?: 'private' | 'group';
    fromId?: number;
    text?: string;
    messageId?: number | undefined;
  } = {},
): Promise<{ text: string | null; alert: boolean }> {
  const message = lastSent(chatId);
  const id = telegram.press(chatId, options.messageId ?? message?.messageId ?? 1, data, options);
  // The bot's handler answers first and edits the messages after; it is done when the bot asks
  // for the updates after this one.
  await waitFor(() => telegram.handled(id), `the bot to handle ${data}`);
  const answer = telegram.answers.find((a) => a.id === id);
  return { text: answer?.text ?? null, alert: answer?.alert ?? false };
}

let objectCount = 0;

/** A plate version that makes four feather clips A and two clips B, for runs with parts to reject. */
async function clipPlate(): Promise<{
  plateId: string;
  filamentId: string;
  versionId: string;
  clipA: string;
  clipB: string;
}> {
  const tower = await t.models.createModel({
    vendor: 'Whisker Works',
    name: 'Cat Tower',
    bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
  });
  const { id: profileId } = await t.models.createProfile({
    modelId: tower.id,
    name: 'Cat Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  const { id: clipA } = await t.parts.create('Feather clip A');
  const { id: clipB } = await t.parts.create('Feather clip B');
  const { id: pla } = await t.colours.createProfile({
    name: 'Cat PLA Black',
    printerProfileId: profileId,
    material: 'PLA',
  });
  const plate = await t.plates.create({
    name: 'Wand clips',
    printerProfileId: profileId,
    requiredTags: [],
  });
  const version = await t.plates.addVersion(plate.id, {
    yields: { [clipA]: 4, [clipB]: 2 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 12 }],
    bedTempC: 60,
    durationS: 3600,
  });
  return { plateId: plate.id, filamentId: pla, versionId: version.id, clipA, clipB };
}

/** A printer that waits to be cleared, with the run that ended on it. */
async function waitingPlate(
  name: string,
  made: {
    versionId: string;
    yields: Record<string, number>;
    /** What the printer skipped, by part id. */
    skipped?: Record<string, number>;
    /** `printer` for a print started at the printer: its parts come from its yields, with no lines. */
    source?: 'manager' | 'printer';
  } | null = null,
): Promise<{ printerId: string; runId: string }> {
  const printer = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'cat-key',
  });
  await t.printers.updateRuntime(printer.id, {
    mode: 'auto',
    needsCheck: null,
    everConnected: true,
    plateCleared: false,
    lastJobState: 'complete',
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
  await t.farm.reload(printer.id);
  t.clock.advance(1_000);
  const run = await t.runs.create({
    printerId: printer.id,
    printerName: name,
    versionId: made?.versionId ?? null,
    source: made === null ? 'external' : (made.source ?? 'manager'),
    startedBy: null,
    path: 'wand-handles.gcode',
    state: 'printing',
    yields: made?.yields ?? {},
    allocation:
      made?.source === 'printer'
        ? []
        : Object.entries(made?.yields ?? {}).map(([partId, count]) => ({
            orderId: null,
            partId,
            count,
          })),
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
  });
  await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
  if (made !== null && Object.keys(made.skipped ?? {}).length > 0) {
    const names: string[] = [];
    const rows = [];
    for (const [partId, count] of Object.entries(made.skipped ?? {})) {
      for (let index = 0; index < count; index += 1) {
        names.push(`${partId}_${index}`);
        rows.push({
          version_id: made.versionId,
          position: objectCount,
          name: `${partId}_${index}`,
          outline: null,
          part_id: partId,
        });
        objectCount += 1;
      }
    }
    await t.database.db.insertInto('plate_version_objects').values(rows).execute();
    await t.runs.setExcluded(run.id, names);
  }
  return { printerId: printer.id, runId: run.id };
}

function event(kind: string, printerId: string, printerName: string, reason?: string): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind,
    printerId,
    printerName,
    ...(reason === undefined ? {} : { reason }),
    createdAt: '2026-10-26T04:00:00.000Z',
  };
}

/** Pushes the events as one message to every chat and sends it now. */
async function announce(...pushed: FarmEvent[]): Promise<void> {
  for (const one of pushed) await notifier.push(one);
  await notifier.stop();
}

const isCleared = async (printerId: string) =>
  (await t.printers.get(printerId))?.plateCleared === true;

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
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  userIds.socks = (await t.createUser('socks', 'meow-meow', ['operator'])).id;
  userIds.tiger = (await t.createUser('tiger', 'mrrp-mrrp', ['operator'])).id;
  await t.accounts.createRole('clearer', {
    labels: { en: 'Clearer' },
    permissions: ['printers.view', 'printers.operate', 'notifications.view'],
  });
  userIds.luna = (await t.createUser('luna', 'nap-nap-nap', ['clearer'])).id;
  await t.createUser('pumpkin', 'prrr-prrr', ['viewer']);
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
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { notificationGroupS: 30 },
  });
  const luna = await t.login('luna', 'nap-nap-nap');
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: luna },
    payload: { language: 'uk' },
  });
  const socks = await t.login('socks', 'meow-meow');
  await link(socks, SOCKS, 'private', token);
  await link(luna, LUNA, 'private', token);
  await link(await t.login('tiger', 'mrrp-mrrp'), TIGER, 'private', token);
  await link(await t.login('pumpkin', 'prrr-prrr'), PUMPKIN, 'private', token);
  await link(socks, GROUP, 'group', token);
  userIds.ginger = (await t.createUser('ginger', 'mew-mew-mew', ['operator'])).id;
  await t.channels.createCode(userIds.ginger, 'telegram', 'ginger-code', new Date('2099-01-01'));
  await t.channels.redeemCode('ginger-code', 'telegram', String(GINGER_CHAT), t.clock.now(), {
    actor: String(GINGER),
  });

  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  const client = createPlasticBarrelClient(baseUrl, { token });
  telegram = await FakeTelegram.start();
  // The links and settings are all made above and no test changes them. A cache that read them
  // again for every chat of every edit made each press a dozen requests, a second or more on a
  // loaded machine.
  const links = new LinkCache(client, 600_000);
  // The bot talks to whichever notifier is current, so a test can swap in one that remembers nothing.
  host = {
    show: (...args) => notifier.show(...args),
    finish: (...args) => notifier.finish(...args),
    detailsRunAt: (...args) => notifier.detailsRunAt(...args),
  };
  bot = createBot({
    token: '123:test',
    apiRoot: telegram.apiRoot,
    client,
    links,
    buttons: host,
    clock: { now: () => botNow },
    onError: (error) => errors.push(error),
  });
  makeNotifier = (farmStartsNext) =>
    new Notifier({
      links,
      ...notifierOutbox(bot.api),
      picture: bedPictureOutbox(bot.api, async (path) => {
        const picture = pictures.get(path);
        if (picture === undefined) throw new Error(`The farm answered 404 for ${path}`);
        return picture;
      }),
      waitingRuns: waitingRunsOf(client),
      detailsRun: detailsRunOf(client),
      explains: true,
      asksAi: async () => asksAi,
      ...(farmStartsNext === undefined ? {} : { farmStartsNext }),
      webUrl: WEB,
      onError: (error) => errors.push(error),
    });
  notifier = makeNotifier();
  void bot.start();
  events = new EventsClient({
    baseUrl,
    token,
    client,
    onNotification: (one) => void notifier.push(one),
    backoffInitialMs: 20,
    backoffMaxMs: 80,
  });
  await events.start();
  // A whole test server, five people with their password hashes, the bot and its event stream:
  // building the server alone compiles every route's schemas, about two seconds of CPU, and several
  // times that on a loaded machine.
}, 30_000);

afterAll(async () => {
  await events?.stop();
  await bot?.stop();
  await telegram?.stop();
  await t?.close();
});

describe('buttons under print finished', () => {
  it('shows Cleared, Cleared repeat and Rejects… to people who may, in their language', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print finished`,
      rows: [
        [
          { text: '✅ Cleared', data: clearButtonData('c', runId) },
          { text: '🔁 Cleared, repeat', data: clearButtonData('r', runId) },
          { text: '🗑 Rejects…', data: clearButtonData('x', runId) },
        ],
      ],
    });
    // Luna may clear but not start prints, so there is no repeat.
    expect(shown(LUNA)).toEqual({
      text: `${name}: друк завершено`,
      rows: [
        [
          { text: '✅ Знято', data: clearButtonData('c', runId) },
          { text: '🗑 Брак…', data: clearButtonData('x', runId) },
        ],
      ],
    });
    // A viewer cannot clear plates, so the notification comes without buttons.
    expect(shown(PUMPKIN).rows).toEqual([]);
    // A group chat shows them all: whoever presses is judged on their own.
    expect(
      shown(GROUP)
        .rows.flat()
        .map((button) => button.data),
    ).toEqual([
      clearButtonData('c', runId),
      clearButtonData('r', runId),
      clearButtonData('x', runId),
    ]);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('leaves out Cleared, repeat when the farm starts the printer’s next plate itself', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    const old = notifier;
    notifier = makeNotifier(async () => new Set([printerId]));
    try {
      await announce(event('print_finished', printerId, name));
      expect(shown(SOCKS).rows).toEqual([
        [
          { text: '✅ Cleared', data: clearButtonData('c', runId) },
          { text: '🗑 Rejects…', data: clearButtonData('x', runId) },
        ],
      ]);
    } finally {
      notifier = old;
    }
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('a grouped message has one row per printer', async () => {
    const [first, second] = [cat(), cat()];
    const mittens = await waitingPlate(first);
    const whiskers = await waitingPlate(second);
    await announce(
      event('print_finished', mittens.printerId, first),
      event('print_finished', whiskers.printerId, second),
    );
    expect(shown(SOCKS).text).toBe(
      `2 notifications:\n${first}: print finished\n${second}: print finished`,
    );
    expect(shown(SOCKS).rows).toEqual([
      [
        { text: `✅ ${first}: Cleared`, data: clearButtonData('c', mittens.runId) },
        { text: `🔁 ${first}: Cleared, repeat`, data: clearButtonData('r', mittens.runId) },
        { text: `🗑 ${first}: Rejects…`, data: clearButtonData('x', mittens.runId) },
      ],
      [
        { text: `✅ ${second}: Cleared`, data: clearButtonData('c', whiskers.runId) },
        { text: `🔁 ${second}: Cleared, repeat`, data: clearButtonData('r', whiskers.runId) },
        { text: `🗑 ${second}: Rejects…`, data: clearButtonData('x', whiskers.runId) },
      ],
    ]);
    await press(SOCKS, clearButtonData('c', mittens.runId));
    await press(SOCKS, clearButtonData('c', whiskers.runId));
  });

  it('callback data stays under the 64 bytes Telegram allows', () => {
    const run = '00000000-0000-4000-8000-000000000000';
    for (const action of ['c', 'r', 'x', 'all', 'some'] as const) {
      expect(Buffer.byteLength(clearButtonData(action, run))).toBeLessThan(64);
    }
    expect(Buffer.byteLength(spoolButtonData(run))).toBeLessThan(64);
    expect(Buffer.byteLength(detailsButtonData(run))).toBeLessThan(64);
    expect(Buffer.byteLength(stepButtonData(run, 19, 999))).toBeLessThan(64);
    expect(Buffer.byteLength(typeButtonData(run, 19))).toBeLessThan(64);
  });
});

describe('pressing Cleared', () => {
  it('clears as the person who pressed', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(SOCKS, clearButtonData('c', runId));
    expect(answer).toEqual({ text: 'Cleared.', alert: false });
    expect(await isCleared(printerId)).toBe(true);
    expect((await t.runs.get(runId))?.settledAt).not.toBeNull();
  });

  it('removes the buttons and says who did it', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const message = lastSent(SOCKS);
    const inGroup = lastSent(GROUP);
    await press(SOCKS, clearButtonData('c', runId));
    expect(shown(SOCKS, message)).toEqual({
      text: `${name}: print finished ✓ cleared by socks`,
      rows: [],
    });
    // The group chat's copy of the notification says the same, and its buttons go too.
    expect(shown(GROUP, inGroup)).toEqual({
      text: `${name}: print finished ✓ cleared by socks`,
      rows: [],
    });
    // Luna reads it in her language.
    expect(shown(LUNA).text).toBe(`${name}: друк завершено ✓ знято: socks`);
  });

  it('in a grouped message only the printer that was cleared loses its row', async () => {
    const [first, second] = [cat(), cat()];
    const mittens = await waitingPlate(first);
    const whiskers = await waitingPlate(second);
    await announce(
      event('print_finished', mittens.printerId, first),
      event('print_finished', whiskers.printerId, second),
    );
    await press(SOCKS, clearButtonData('c', mittens.runId));
    expect(shown(SOCKS)).toEqual({
      text: `2 notifications:\n${first}: print finished ✓ cleared by socks\n${second}: print finished`,
      rows: [
        [
          { text: `✅ ${second}: Cleared`, data: clearButtonData('c', whiskers.runId) },
          { text: `🔁 ${second}: Cleared, repeat`, data: clearButtonData('r', whiskers.runId) },
          { text: `🗑 ${second}: Rejects…`, data: clearButtonData('x', whiskers.runId) },
        ],
      ],
    });
    await press(SOCKS, clearButtonData('c', whiskers.runId));
  });

  it('a stale button answers already cleared', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    await press(SOCKS, clearButtonData('c', runId));
    // Somebody presses the same button again, from a copy that still showed it.
    const again = await press(GROUP, clearButtonData('c', runId), {
      chatType: 'group',
      fromId: TIGER,
    });
    expect(again).toEqual({ text: 'The plate is already cleared.', alert: false });
    expect(await isCleared(printerId)).toBe(true);
  });

  it('a press in a group acts as the person who pressed, not as the group’s owner', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('r', runId), {
      chatType: 'group',
      fromId: TIGER,
    });
    // The run has no plate version, so the repeat cannot start and tells whoever pressed.
    expect(answer.text).toBe(
      'Cleared, but the print did not start again. I sent you the reason in our private chat.',
    );
    const told = (chatId: number) =>
      sentTo(chatId).some((m) => m.text.startsWith(`${name}: the repeat did not start`));
    await flushUntil(() => told(TIGER), 'the repeat notification for tiger');
    expect(told(SOCKS)).toBe(false);
    expect(await isCleared(printerId)).toBe(true);
    expect(
      shown(
        GROUP,
        sentTo(GROUP).find((m) => m.text.startsWith(name)),
      ).text,
    ).toBe(`${name}: print finished ✓ cleared by tiger, repeat`);
  });

  it('a press in a group finds the presser by their Telegram id, not by a chat of that id', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('c', runId), {
      chatType: 'group',
      fromId: GINGER,
    });
    expect(answer.alert).not.toBe(true);
    expect(await isCleared(printerId)).toBe(true);
    expect(
      shown(
        GROUP,
        sentTo(GROUP).find((m) => m.text.startsWith(name)),
      ).text,
    ).toBe(`${name}: print finished ✓ cleared by ginger`);
  });

  it('a press in a group by someone without a private link gets the refusal', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('c', runId), {
      chatType: 'group',
      fromId: STRANGER,
    });
    expect(answer).toEqual({
      text: 'Link your own chat with this bot first, then press the button again.',
      alert: true,
    });
    expect(await isCleared(printerId)).toBe(false);
    expect(shown(GROUP).rows).not.toEqual([]);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('a person who may not clear gets the refusal and nothing changes', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('c', runId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
    expect(await isCleared(printerId)).toBe(false);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('a person who may clear but not start prints is refused a repeat', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('r', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(answer.text).toBe('Ваш акаунт не має права запускати друк.');
    expect(await isCleared(printerId)).toBe(false);
    await press(SOCKS, clearButtonData('c', runId));
  });
});

describe('All rejected without prints.reject', () => {
  it('is refused in words that say why, and nothing changes', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(GROUP, clearButtonData('all', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(answer.text).toBe('Ваш акаунт не має права вказувати брак.');
    expect(await isCleared(printerId)).toBe(false);
    await press(SOCKS, clearButtonData('c', runId));
  });
});

describe('Cleared, repeat', () => {
  it('that cannot start sends the reason with a link', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(SOCKS, clearButtonData('r', runId));
    expect(answer.text).toBe(
      'Cleared, but the print did not start again. I sent you the reason in our private chat.',
    );
    // The notification the farm raises for the person who pressed arrives through the events.
    await flushUntil(
      () => sentTo(SOCKS).some((m) => m.text.startsWith(`${name}: the repeat did not start`)),
      'the repeat notification',
    );
    expect(sentTo(SOCKS).at(-1)?.text).toBe(
      `${name}: the repeat did not start: the last print has no plate version to repeat\n${WEB}/printers/${printerId}`,
    );
  });
});

describe('Rejects…', () => {
  it('opens All rejected and Some rejected under that printer', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const answer = await press(SOCKS, clearButtonData('x', runId));
    expect(answer.text).toBeNull();
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print finished`,
      rows: [
        [
          { text: '❌ All rejected', data: clearButtonData('all', runId) },
          { text: '◐ Some rejected', data: clearButtonData('some', runId) },
        ],
        [{ text: '🔧 Repair, all rejected', data: repairButtonData('p', runId) }],
        // The run has no parts to count, so there is no stepper and no Done.
        [{ text: '↩ Back', data: stepperButtonData('b', runId) }],
      ],
    });
    expect(await isCleared(printerId)).toBe(false);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('All rejected clears the plate and rejects every part', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    await press(SOCKS, clearButtonData('x', runId));
    const answer = await press(SOCKS, clearButtonData('all', runId));
    expect(answer.text).toBe('Cleared, all parts rejected.');
    expect(await isCleared(printerId)).toBe(true);
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print finished ✓ cleared by socks, all rejected`,
      rows: [],
    });
  });

  it('Some rejected clears the plate and says the numbers are still needed', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    await press(SOCKS, clearButtonData('x', runId));
    const answer = await press(SOCKS, clearButtonData('some', runId));
    expect(answer.text).toBe('Cleared. The number of rejects is still needed.');
    expect(await isCleared(printerId)).toBe(true);
    // The run here has no parts, so there is nothing to mark; the API test covers the mark.
    expect((await t.runs.get(runId))?.settledAt).not.toBeNull();
    expect(shown(SOCKS).text).toBe(`${name}: print finished ✓ cleared by socks, some rejected`);
  });
});

describe('Repair, all rejected', () => {
  it('ticks reasons, asks for the note of Other, and sends the printer to repair', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    await press(SOCKS, clearButtonData('x', runId));
    expect((await press(SOCKS, repairButtonData('p', runId))).text).toBeNull();
    expect(shown(SOCKS).rows[0]?.map(({ text }) => text)).toEqual([
      'Clogged nozzle',
      'Adhesion problem',
    ]);
    await press(SOCKS, repairButtonData('t', runId, 0));
    expect(shown(SOCKS).rows[0]?.[0]?.text).toBe('✓ Clogged nozzle');
    const before = sentTo(SOCKS).length;
    await press(SOCKS, repairButtonData('t', runId, 6));
    await waitFor(() => sentTo(SOCKS).length > before, 'the question for the note');
    expect(lastSent(SOCKS)?.text).toBe(`Write what happened to ${name} in your next message.`);
    await typeReply(SOCKS, 'cracked fan duct', undefined);
    expect(lastSent(SOCKS)?.text).toBe('Noted. Press Done to send the printer to repair.');
    const answer = await press(SOCKS, repairButtonData('d', runId));
    expect(answer.text).toBe(
      `Cleared, all parts rejected. ${name} is in repair: clogged nozzle, cracked fan duct.`,
    );
    expect(await isCleared(printerId)).toBe(true);
    expect(t.farm.view(printerId)).toMatchObject({
      mode: 'out_of_service',
      repair: { reasons: ['clogged_nozzle', 'other'], note: 'cracked fan duct', via: 'bot' },
    });
  });
});

describe('a press after the bot forgot the message', () => {
  it('still clears, and takes the buttons off with a note on the text', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const message = lastSent(SOCKS);
    // A restart: the new notifier remembers no message.
    const old = notifier;
    notifier = makeNotifier();
    try {
      const answer = await press(SOCKS, clearButtonData('c', runId), {
        text: `${name}: print finished`,
      });
      expect(answer.text).toBe('Cleared.');
      expect(await isCleared(printerId)).toBe(true);
      expect(shown(SOCKS, message)).toEqual({
        text: `${name}: print finished\n✓ cleared by socks`,
        rows: [],
      });
    } finally {
      notifier = old;
    }
  });
});

describe('Spool replaced', () => {
  async function runout(name: string) {
    const { printerId } = await waitingPlate(name);
    await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${printerId}/filament`,
      cookies: { pb_session: await t.login('socks', 'meow-meow') },
      payload: { filament: { material: 'PLA', colour: 'black', remainingG: 30 } },
    });
    await announce(event('print_paused', printerId, name, 'runout'));
    return printerId;
  }

  it('under a runout calls the request', async () => {
    const name = cat();
    const printerId = await runout(name);
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print paused, out of filament`,
      rows: [[{ text: 'Spool replaced', data: spoolButtonData(printerId) }]],
    });
    const answer = await press(SOCKS, spoolButtonData(printerId));
    expect(answer).toEqual({ text: 'Spool replaced.', alert: false });
    expect(t.farm.view(printerId)?.spool?.remainingG).toBeGreaterThan(30);
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print paused, out of filament ✓ spool replaced by socks`,
      rows: [],
    });
  });

  it('is not offered under other notifications or to people who cannot operate', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('print_paused', printerId, name, 'jam'));
    expect(shown(SOCKS).rows).toEqual([]);
    await announce(event('print_paused', printerId, name, 'runout'));
    expect(shown(SOCKS).rows).toHaveLength(1);
    expect(shown(PUMPKIN).rows).toEqual([]);
  });

  it('answers a press by someone who may not operate with the refusal', async () => {
    const name = cat();
    const printerId = await runout(name);
    const answer = await press(GROUP, spoolButtonData(printerId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
    expect(t.farm.view(printerId)?.spool?.remainingG).toBe(30);
  });

  it('says when the printer’s filament is not known', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('print_paused', printerId, name, 'runout'));
    const answer = await press(SOCKS, spoolButtonData(printerId));
    expect(answer.text).toBe('The printer’s filament is not known, so nothing was changed.');
    expect(shown(SOCKS).rows).not.toEqual([]);
  });
});

describe('Switch off and Back to auto (printer control spec 11)', () => {
  it('puts Switch off under a left-on warning only', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('printer_warning', printerId, name, 'driver_overheating'));
    expect(shown(SOCKS).rows).toEqual([]);
    await announce(event('printer_warning', printerId, name, 'left_on'));
    expect(shown(SOCKS).rows).toEqual([
      [{ text: 'Switch off', data: switchOffButtonData(printerId) }],
    ]);
    expect(shown(PUMPKIN).rows).toEqual([]);
  });

  it('returns a printer left in manual to auto, and says who did it', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await t.farm.setMode(printerId, 'manual');
    await announce(event('manual_left', printerId, name, '2026-10-26T03:30:00.000Z'));
    expect(shown(SOCKS)).toEqual({
      text: `${name} is still in manual. Return it to auto?`,
      rows: [[{ text: 'Back to auto', data: autoButtonData(printerId) }]],
    });
    expect(await press(SOCKS, autoButtonData(printerId))).toEqual({
      text: 'Back in auto.',
      alert: false,
    });
    expect(t.farm.view(printerId)?.mode).toBe('auto');
    expect(shown(SOCKS).text).toBe(
      `${name} is still in manual. Return it to auto? ✓ back in auto: socks`,
    );
  });

  it('answers someone who may not with "You may not do that"', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await t.farm.setMode(printerId, 'manual');
    await announce(event('manual_left', printerId, name));
    const answer = await press(GROUP, autoButtonData(printerId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('You may not do that.');
    expect(t.farm.view(printerId)?.mode).toBe('manual');
  });
});

describe('The bed is empty, print (empty bed check spec)', () => {
  /** The words of a held start and its button, as every chat gets them. */
  const words = (name: string) =>
    `${name}: needs a check: the camera sees something on the bed. The next print waits`;

  it('shows the picture under the message, and a press lets the farm print again', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    pictures.set(`/api/printers/${printerId}/bed-check/picture`, picture);
    await t.farm.latchNeedsCheck(printerId, 'bed_not_empty');
    const before = sentTo(SOCKS).length;
    await announce(event('needs_check', printerId, name, 'bed_not_empty'));
    await waitFor(() => sentTo(SOCKS).length >= before + 2, 'the picture');
    const [message, photo] = sentTo(SOCKS).slice(-2);
    expect(message).toMatchObject({
      text: words(name),
      rows: [[{ text: 'The bed is empty, print', data: bedEmptyButtonData(printerId) }]],
    });
    expect(photo).toMatchObject({ photo: picture, silent: true });
    // Who may only look at printers gets no button.
    expect(sentTo(PUMPKIN).filter((one) => one.text === words(name))).toMatchObject([{ rows: [] }]);

    expect(
      await press(SOCKS, bedEmptyButtonData(printerId), { messageId: message?.messageId }),
    ).toEqual({ text: 'The bed is empty. The farm can print again.', alert: false });
    expect(t.farm.view(printerId)?.needsCheck).toBeNull();
    expect(shown(SOCKS, message)).toEqual({
      text: `${words(name)} ✓ the bed is empty, said socks`,
      rows: [],
    });
    expect(
      await press(SOCKS, bedEmptyButtonData(printerId), { messageId: message?.messageId }),
    ).toEqual({ text: 'The printer no longer waits for this answer.', alert: false });
  });

  it('keeps the message when there is no picture, and other checks have no button', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('needs_check', printerId, name, 'bed_not_empty'));
    expect(shown(SOCKS).text).toBe(words(name));
    await waitFor(() => errors.length > 0, 'the missing picture');
    errors.length = 0;
    await announce(event('needs_check', printerId, name, 'homing_failed'));
    expect(shown(SOCKS).rows).toEqual([]);
  });
});

describe('Explain (explain printer stops spec)', () => {
  const LOST = "Lost communication with MCU 'mcu'";

  /** A stored notification about a stop, as the event stream carries it. */
  async function stopOf(name: string, detail: string, stopCause: string | null) {
    const { printerId } = await waitingPlate(name);
    const { id } = await t.notifications.add({
      kind: 'needs_check',
      printerId,
      printerName: name,
      reason: 'klipper_error',
      detail,
      createdAt: t.clock.now(),
    });
    return { ...event('needs_check', printerId, name, 'klipper_error'), id, detail, stopCause };
  }

  it('stands under a stop the farm knows, for a viewer too, and leaves the message as it was', async () => {
    const name = cat();
    const known = await stopOf(name, LOST, 'board_lost');
    await announce({ ...known, stopCause: null });
    const plain = shown(SOCKS);
    expect(plain.rows).toEqual([]);
    await announce(known);
    const rows = [[{ text: 'Explain', data: explainButtonData(known.id) }]];
    expect(shown(SOCKS)).toEqual({ text: plain.text, rows });
    expect(shown(PUMPKIN).rows).toEqual(rows);
    expect(shown(GROUP).rows).toEqual(rows);
    expect(shown(LUNA).rows).toEqual([[{ text: 'Пояснити', data: explainButtonData(known.id) }]]);
  });

  it('stands under an unknown stop only while the farm asks the AI, for whoever may ask', async () => {
    const name = cat();
    const unknown = await stopOf(name, 'The cat sat on the bed', null);
    await announce(unknown);
    expect(shown(SOCKS).rows).toEqual([]);
    asksAi = true;
    try {
      await announce(unknown);
      const rows = [[{ text: 'Explain', data: askStopButtonData(unknown.printerId ?? '') }]];
      expect(shown(SOCKS).rows).toEqual(rows);
      expect(shown(GROUP).rows).toEqual(rows);
      // A check that no stop of Klipper caused has nothing to explain.
      await announce({ ...unknown, id: crypto.randomUUID(), detail: null });
      expect(shown(SOCKS).rows).toEqual([]);
      const restart = { reason: 'restart', detail: 'config' };
      await announce({ ...unknown, id: crypto.randomUUID(), ...restart });
      expect(shown(SOCKS).rows).toEqual([]);
    } finally {
      asksAi = false;
    }
  });

  it('knows what its messages are about', async () => {
    const [first, second] = [cat(), cat()];
    const one = await stopOf(first, LOST, 'board_lost');
    const two = await stopOf(second, LOST, 'board_lost');
    const about = () => notifier.subjectAt(String(SOCKS), lastSent(SOCKS)?.messageId ?? 0);
    await announce({ ...one, stopCause: null });
    expect(about()).toEqual({ type: 'printer', id: one.printerId });
    await announce(one, two);
    expect(about()).toBeNull();
    expect(notifier.subjectAt(String(SOCKS), 9999)).toBeNull();
  });

  it('names the printer on the button of a grouped message, once for a printer', async () => {
    const [first, second] = [cat(), cat()];
    const one = await stopOf(first, LOST, 'board_lost');
    const two = await stopOf(second, LOST, 'board_lost');
    const failed = { ...one, id: crypto.randomUUID(), kind: 'print_failed' };
    // The farm raises the check first; its button stays until the printer is checked.
    await announce(one, failed, two);
    expect(shown(SOCKS).rows).toEqual([
      [{ text: `${first}: Explain`, data: explainButtonData(one.id) }],
      [{ text: `${second}: Explain`, data: explainButtonData(two.id) }],
    ]);
  });

  it('answers in reply to the message, to everyone who presses, and keeps the button', async () => {
    const name = cat();
    const known = await stopOf(name, LOST, 'board_lost');
    await announce(known);
    const asked = lastSent(GROUP);
    for (const fromId of [SOCKS, PUMPKIN]) {
      const id = telegram.press(GROUP, asked?.messageId ?? 1, explainButtonData(known.id), {
        chatType: 'group',
        fromId,
      });
      await waitFor(() => telegram.handled(id), 'the explanation');
      expect(lastSent(GROUP)).toMatchObject({ replyTo: asked?.messageId, rows: [] });
      expect(lastSent(GROUP)?.text).toBe(
        [
          `${name}: The printer lost contact with its control board.`,
          '',
          'What to check:',
          '1. Check the power to the printer: the switch, the plug, the extension lead.',
          '2. Switch the printer off and check the cable to the control board, if it is a separate one.',
          '3. Then switch it on and restart the firmware.',
        ].join('\n'),
      );
    }
    expect(sentTo(GROUP).filter((message) => message.replyTo === asked?.messageId)).toHaveLength(2);
    expect(shown(GROUP, asked).rows).toHaveLength(1);
  });

  it('answers in the language of the chat', async () => {
    const known = await stopOf(cat(), LOST, 'board_lost');
    await announce(known);
    await press(LUNA, explainButtonData(known.id));
    expect(lastSent(LUNA)?.text).toContain('Принтер втратив зв’язок зі своєю платою керування.');
    expect(lastSent(LUNA)?.text).toContain('Що перевірити:');
  });

  it('says when the message is gone, and refuses someone unlinked', async () => {
    const known = await stopOf(cat(), LOST, 'board_lost');
    await announce(known);
    const count = sentTo(GROUP).length;
    expect(await press(SOCKS, explainButtonData(crypto.randomUUID()))).toEqual({
      text: 'This stop is no longer in the log.',
      alert: false,
    });
    const refused = await press(GROUP, explainButtonData(known.id), {
      chatType: 'group',
      fromId: STRANGER,
    });
    expect(refused.alert).toBe(true);
    expect(sentTo(GROUP)).toHaveLength(count);
  });
});

describe('"Spool replaced?" (spec 4.5.16)', () => {
  async function asked(name: string) {
    const { printerId } = await waitingPlate(name);
    await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${printerId}/filament`,
      cookies: { pb_session: await t.login('socks', 'meow-meow') },
      payload: { filament: { material: 'PLA', colour: 'black', remainingG: 400 } },
    });
    await t.farm.askSpoolReplaced(printerId, null);
    await announce(event('spool_replaced_question', printerId, name));
    return printerId;
  }

  it('asks with Yes, which replaces the spool, and No', async () => {
    const name = cat();
    const printerId = await asked(name);
    expect(shown(SOCKS)).toEqual({
      text: `${name}: the print went on after a runout. Spool replaced?`,
      rows: [
        [
          { text: 'Yes', data: spoolButtonData(printerId) },
          { text: 'No', data: spoolKeptButtonData(printerId) },
        ],
      ],
    });
    const answer = await press(SOCKS, spoolButtonData(printerId));
    expect(answer).toEqual({ text: 'Spool replaced.', alert: false });
    expect(t.farm.view(printerId)?.spool?.remainingG).toBeGreaterThan(400);
    expect(shown(SOCKS).rows).toEqual([]);
  });

  it('No closes the question and leaves the spool', async () => {
    const name = cat();
    const printerId = await asked(name);
    const answer = await press(SOCKS, spoolKeptButtonData(printerId));
    expect(answer).toEqual({ text: 'Noted: the same spool.', alert: false });
    expect(t.farm.view(printerId)?.spoolQuestion ?? null).toBeNull();
    expect(t.farm.view(printerId)?.spool?.remainingG).toBe(400);
    expect(shown(SOCKS)).toEqual({
      text: `${name}: the print went on after a runout. Spool replaced? ✓ same spool, said socks`,
      rows: [],
    });
  });

  it('No from someone who may not operate changes nothing', async () => {
    const name = cat();
    const printerId = await asked(name);
    const answer = await press(GROUP, spoolKeptButtonData(printerId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
    expect(t.farm.view(printerId)?.spoolQuestion).not.toBeNull();
  });
});

/** Presses a button under the message `messageId` of a chat and waits for the bot's answer. */
async function pressOn(
  chatId: number,
  messageId: number | undefined,
  data: string,
  options: { chatType?: 'private' | 'group'; fromId?: number } = {},
): Promise<string | null> {
  const id = telegram.press(chatId, messageId ?? 1, data, options);
  await waitFor(() => telegram.handled(id), `the bot to handle ${data}`);
  return telegram.answers.find((a) => a.id === id)?.text ?? null;
}

/**
 * The rows that ask for the rejects of one part: All rejected and Some rejected while the plate
 * waits to be cleared, the part, a number button for each count it may have, the pencil and Back.
 */
function asking(
  runId: string,
  part: { index: number; name: string; min: number; max: number },
  options: { total?: number; clearing?: boolean } = {},
) {
  const { total = 2, clearing = true } = options;
  const counts =
    part.max <= 10
      ? Array.from({ length: part.max - part.min + 1 }, (_, i) => part.min + i)
      : [part.min];
  const numbers = [];
  for (let i = 0; i < counts.length; i += 6) {
    numbers.push(
      counts
        .slice(i, i + 6)
        .map((count) => ({ text: String(count), data: stepButtonData(runId, part.index, count) })),
    );
  }
  const label = total > 1 ? `${part.name} (${part.index + 1}/${total})` : part.name;
  return [
    ...(clearing
      ? [
          [
            { text: '❌ All rejected', data: clearButtonData('all', runId) },
            { text: '◐ Some rejected', data: clearButtonData('some', runId) },
          ],
          [{ text: '🔧 Repair, all rejected', data: repairButtonData('p', runId) }],
        ]
      : []),
    [{ text: `${label}: how many rejected?`, data: stepperButtonData('n', runId) }],
    ...numbers,
    [
      { text: '✏️', data: typeButtonData(runId, part.index) },
      { text: '↩ Back', data: stepperButtonData('b', runId) },
    ],
  ];
}

const clipA = (min = 0) => ({ index: 0, name: 'Feather clip A', min, max: 4 });
const clipB = (min = 0) => ({ index: 1, name: 'Feather clip B', min, max: 2 });

/** The prompt the bot sent last in a chat that asks for a typed number. */
const prompt = (chatId: number) => sentTo(chatId).findLast((m) => m.forceReply !== null);

/** Types `text` in a chat as a reply to `replyTo`, and waits until the bot has read it. */
async function typeReply(
  chatId: number,
  text: string,
  replyTo: number | undefined,
  options: { chatType?: 'private' | 'group'; fromId?: number } = {},
): Promise<void> {
  const before = telegram.sent.length + telegram.edits.length;
  telegram.say(chatId, text, 'en', options.chatType ?? 'private', {
    ...(options.fromId === undefined ? {} : { fromId: options.fromId }),
    ...(replyTo === undefined ? {} : { replyTo }),
  });
  await waitFor(
    () => telegram.sent.length + telegram.edits.length > before,
    `the bot to answer ${text}`,
  );
}

describe('counting rejects (owner, 02.12)', () => {
  let plate: Awaited<ReturnType<typeof clipPlate>>;
  beforeAll(async () => {
    plate = await clipPlate();
  });

  async function opened(skipped?: Record<string, number>) {
    const name = cat();
    const made = {
      versionId: plate.versionId,
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
      ...(skipped === undefined ? {} : { skipped }),
    };
    const waiting = await waitingPlate(name, made);
    await announce(event('print_finished', waiting.printerId, name));
    return { ...waiting, name };
  }

  it('Rejects… shows All rejected, Some rejected and the numbers of the first part', async () => {
    const { runId, name } = await opened();
    const answer = await press(SOCKS, clearButtonData('x', runId));
    expect(answer.text).toBeNull();
    expect(shown(SOCKS)).toEqual({ text: `${name}: print finished`, rows: asking(runId, clipA()) });
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('the numbers start from the clips the printer skipped', async () => {
    const { runId } = await opened({ [plate.clipA]: 1 });
    await press(SOCKS, clearButtonData('x', runId));
    expect(shown(SOCKS).rows).toEqual(asking(runId, clipA(1)));
    // The printer skipped one, so fewer cannot be pressed even with an old button.
    await press(SOCKS, stepButtonData(runId, 0, 0));
    expect(shown(SOCKS).rows).toEqual(asking(runId, clipA(1)));
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('a number asks for the next part, and the last one clears with the counts', async () => {
    const { printerId, runId, name } = await opened({ [plate.clipA]: 1 });
    await press(SOCKS, clearButtonData('x', runId));
    expect((await press(SOCKS, stepButtonData(runId, 0, 2))).text).toBeNull();
    expect(shown(SOCKS).rows).toEqual(asking(runId, clipB()));
    expect(await isCleared(printerId)).toBe(false);
    const answer = await press(SOCKS, stepButtonData(runId, 1, 1));
    expect(answer.text).toBe('Cleared, 3 rejected.');
    expect(await isCleared(printerId)).toBe(true);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 2, [plate.clipB]: 1 });
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print finished ✓ cleared by socks, 3 rejected`,
      rows: [],
    });
  });

  it('Back returns to the part before, and from the first to the plate’s buttons', async () => {
    const { runId } = await opened();
    await press(SOCKS, clearButtonData('x', runId));
    await press(SOCKS, stepButtonData(runId, 0, 3));
    await press(SOCKS, stepperButtonData('b', runId));
    expect(shown(SOCKS).rows).toEqual(asking(runId, clipA()));
    await press(SOCKS, stepperButtonData('b', runId));
    expect(
      shown(SOCKS)
        .rows.flat()
        .map((button) => button.data),
    ).toEqual([
      clearButtonData('c', runId),
      clearButtonData('r', runId),
      clearButtonData('x', runId),
    ]);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('a press after a restart asks again from the first part', async () => {
    const { runId } = await opened();
    const message = lastSent(SOCKS);
    await press(SOCKS, clearButtonData('x', runId));
    await press(SOCKS, stepButtonData(runId, 0, 3));
    const old = notifier;
    notifier = makeNotifier();
    botNow = new Date(botNow.getTime() + 2 * 3_600_000);
    try {
      // The count given before is forgotten, so the press is not taken for the second part.
      await press(SOCKS, stepButtonData(runId, 1, 2));
      expect(shown(SOCKS, message).rows).toEqual(asking(runId, clipA()));
    } finally {
      notifier = old;
    }
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('opens for anyone who may operate, and refuses counts and All rejected without prints.reject', async () => {
    const { printerId, runId } = await opened();
    const open = await press(GROUP, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(open.text).toBeNull();
    expect(shown(GROUP).rows).toEqual(asking(runId, clipA()));
    const refusal = 'Ваш акаунт не має права вказувати брак.';
    for (const data of [
      stepButtonData(runId, 0, 1),
      typeButtonData(runId, 0),
      clearButtonData('all', runId),
    ]) {
      const answer = await press(GROUP, data, { chatType: 'group', fromId: LUNA });
      expect(answer.text).toBe(refusal);
    }
    expect(shown(GROUP).rows).toEqual(asking(runId, clipA()));
    expect(await isCleared(printerId)).toBe(false);
    const some = await press(GROUP, clearButtonData('some', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(some.text).toBe('Знято. Кількість браку ще треба вказати.');
    expect(await isCleared(printerId)).toBe(true);
  });

  it('a press by someone who may not operate is refused at once', async () => {
    const { printerId, runId } = await opened();
    const answer = await press(GROUP, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
    expect(await isCleared(printerId)).toBe(false);
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('names the parts from the parts list for a print started at the printer', async () => {
    const name = cat();
    const waiting = await waitingPlate(name, {
      versionId: plate.versionId,
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
      source: 'printer',
    });
    await announce(event('print_finished', waiting.printerId, name));
    await press(SOCKS, clearButtonData('x', waiting.runId));
    expect(shown(SOCKS).rows).toEqual(asking(waiting.runId, clipA()));
    await press(SOCKS, clearButtonData('c', waiting.runId));
  });

  it('a part with more than ten on the plate gets its fewest and the pencil', async () => {
    const name = cat();
    const { id: mouse } = await t.parts.create('Laser mouse');
    const version = await t.plates.addVersion(plate.plateId, {
      yields: { [mouse]: 12 },
      slots: [{ slot: 0, filamentProfileId: plate.filamentId, grams: 12 }],
      bedTempC: 60,
      durationS: 3600,
    });
    const waiting = await waitingPlate(name, { versionId: version.id, yields: { [mouse]: 12 } });
    await announce(event('print_finished', waiting.printerId, name));
    await press(SOCKS, clearButtonData('x', waiting.runId));
    expect(shown(SOCKS).rows).toEqual(
      asking(waiting.runId, { index: 0, name: 'Laser mouse', min: 0, max: 12 }, { total: 1 }),
    );
    await press(SOCKS, clearButtonData('c', waiting.runId));
  });

  it('the pencil asks for a typed number, refuses one out of range and takes the next', async () => {
    const { printerId, runId } = await opened({ [plate.clipA]: 1 });
    const message = lastSent(SOCKS);
    await press(SOCKS, clearButtonData('x', runId));
    expect((await press(SOCKS, typeButtonData(runId, 0))).text).toBeNull();
    const asked = prompt(SOCKS);
    expect(asked).toMatchObject({
      text: 'How many Feather clip A were rejected? Type a number from 1 to 4.',
      replyTo: message?.messageId,
    });
    await typeReply(SOCKS, '9', asked?.messageId);
    expect(lastSent(SOCKS)).toMatchObject({
      text: 'Type a number from 1 to 4.',
      forceReply: { selective: true },
    });
    // Typed without a reply in a private chat still answers the question.
    await typeReply(SOCKS, '3', undefined);
    expect(shown(SOCKS, message).rows).toEqual(asking(runId, clipB()));
    await pressOn(SOCKS, message?.messageId, typeButtonData(runId, 1));
    await typeReply(SOCKS, '0', prompt(SOCKS)?.messageId);
    await waitFor(() => lastSent(SOCKS)?.text === 'Cleared, 3 rejected.', 'the answer');
    expect(await isCleared(printerId)).toBe(true);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 3 });
  });

  it('in a group the pencil takes the number from the person who pressed it alone', async () => {
    const { printerId, runId } = await opened();
    const message = lastSent(GROUP);
    await pressOn(GROUP, message?.messageId, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: TIGER,
    });
    await pressOn(GROUP, message?.messageId, typeButtonData(runId, 0), {
      chatType: 'group',
      fromId: TIGER,
    });
    const asked = prompt(GROUP);
    expect(asked?.forceReply).toEqual({ selective: true });
    expect(asked?.text).toBe(
      'Cat, how many Feather clip A were rejected? Type a number from 0 to 4.',
    );
    // Socks answers the prompt meant for Tiger: nothing is taken.
    telegram.say(GROUP, '4', 'en', 'group', { fromId: SOCKS, replyTo: asked?.messageId ?? 0 });
    await typeReply(GROUP, '2', asked?.messageId, { chatType: 'group', fromId: TIGER });
    await waitFor(
      () => JSON.stringify(shown(GROUP, message).rows) === JSON.stringify(asking(runId, clipB())),
      'the second part',
    );
    await pressOn(GROUP, message?.messageId, stepButtonData(runId, 1, 0), {
      chatType: 'group',
      fromId: TIGER,
    });
    expect(await isCleared(printerId)).toBe(true);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 2 });
  });

  it('says the plate is already cleared when it was cleared meanwhile', async () => {
    const { runId } = await opened();
    await press(SOCKS, clearButtonData('c', runId));
    const answer = await press(GROUP, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: TIGER,
    });
    expect(answer.text).toBe('The plate is already cleared.');
  });
});

describe('"say how many parts were rejected" (M2c spec 7)', () => {
  let plate: Awaited<ReturnType<typeof clipPlate>>;
  let admin: string;
  beforeAll(async () => {
    plate = await clipPlate();
    admin = await t.login('whiskers', 'purr-purr');
  });

  const QUESTION = 'say how many parts were rejected';
  const asked = (chatId: number, name: string) =>
    sentTo(chatId).findLast((message) => message.text.includes(`${name}: ${QUESTION}`));
  const cleared = { clearing: false };

  /**
   * A plate of clips cleared with "Some rejected" in socks's chat: the run waits for the numbers
   * and the farm asks for them, in this chat too.
   */
  async function waitingForNumbers(skipped?: Record<string, number>) {
    const name = cat();
    const waiting = await waitingPlate(name, {
      versionId: plate.versionId,
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
      ...(skipped === undefined ? {} : { skipped }),
    });
    await announce(event('print_finished', waiting.printerId, name));
    expect((await press(SOCKS, clearButtonData('some', waiting.runId))).text).toBe(
      'Cleared. The number of rejects is still needed.',
    );
    await flushUntil(() => asked(SOCKS, name) !== undefined, 'the question');
    return { ...waiting, name };
  }

  it('carries Rejects…, which asks for the numbers of each part of the run', async () => {
    const { runId, name } = await waitingForNumbers({ [plate.clipA]: 1 });
    const message = asked(SOCKS, name)?.messageId;
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(runId) }],
    ]);
    expect(await pressOn(SOCKS, message, detailsButtonData(runId))).toBeNull();
    // The plate is cleared, so All rejected and Some rejected are gone; the skipped clip stays.
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual(asking(runId, clipA(1), cleared));
    await pressOn(SOCKS, message, stepperButtonData('b', runId));
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(runId) }],
    ]);
  });

  it('the last number gives the run its numbers and closes the question', async () => {
    const { runId, name } = await waitingForNumbers({ [plate.clipA]: 1 });
    const message = asked(SOCKS, name)?.messageId;
    await pressOn(SOCKS, message, detailsButtonData(runId));
    await pressOn(SOCKS, message, stepButtonData(runId, 0, 2));
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual(asking(runId, clipB(), cleared));
    expect(await pressOn(SOCKS, message, stepButtonData(runId, 1, 1))).toBe('Saved, 3 rejected.');
    const run = await t.runs.get(runId);
    expect(run?.details).toBeNull();
    expect(run?.rejects).toEqual({ [plate.clipA]: 2, [plate.clipB]: 1 });
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([]);
    expect(shown(SOCKS, asked(SOCKS, name)).text).toContain('3 rejected, counted by socks');
    const open = await t.database.db
      .selectFrom('notifications')
      .select('closed_reason')
      .where('kind', '=', 'run_needs_details')
      .where('printer_id', '=', run?.printerId ?? '')
      .execute();
    expect(open.map((row) => row.closed_reason)).toEqual(['details_entered']);
  });

  it('a press after the numbers were given in the app says so and changes nothing', async () => {
    const { runId, name } = await waitingForNumbers();
    const message = asked(SOCKS, name)?.messageId;
    await pressOn(SOCKS, message, detailsButtonData(runId));
    await pressOn(SOCKS, message, stepButtonData(runId, 0, 1));
    const web = await t.app.inject({
      method: 'PUT',
      url: `/api/print-runs/${runId}/rejects`,
      cookies: { pb_session: admin },
      payload: { rejects: { [plate.clipB]: 2 } },
    });
    expect(web.statusCode).toBe(200);
    const given = 'The number of rejects is already entered.';
    expect(await pressOn(SOCKS, message, stepButtonData(runId, 1, 0))).toBe(given);
    expect(await pressOn(SOCKS, message, detailsButtonData(runId))).toBe(given);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipB]: 2 });
  });

  it('in a group, works for a linked person who may report rejects and no one else', async () => {
    const { runId, name, printerId } = await waitingForNumbers();
    // A group chat hears of it when its routing sends it the dispatcher's notifications.
    await announce(event('run_needs_details', printerId, name));
    await flushUntil(() => asked(GROUP, name) !== undefined, 'the question in the group');
    const message = asked(GROUP, name)?.messageId;
    expect(shown(GROUP, asked(GROUP, name)).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(runId) }],
    ]);
    const group = { chatType: 'group' as const };
    const refused = await pressOn(GROUP, message, detailsButtonData(runId), {
      ...group,
      fromId: LUNA,
    });
    expect(refused).toBe('Ваш акаунт не має права вказувати брак.');
    await pressOn(GROUP, message, detailsButtonData(runId), { ...group, fromId: TIGER });
    expect(shown(GROUP, asked(GROUP, name)).rows).toEqual(asking(runId, clipA(), cleared));
    await pressOn(GROUP, message, stepButtonData(runId, 0, 0), { ...group, fromId: TIGER });
    const done = await pressOn(GROUP, message, stepButtonData(runId, 1, 0), {
      ...group,
      fromId: TIGER,
    });
    expect(done).toBe('Saved, 0 rejected.');
    expect((await t.runs.get(runId))?.details).toBeNull();
  });

  /** One more run of the same clips that ended on the printer and waits to be cleared. */
  async function anotherRun(printerId: string, name: string): Promise<string> {
    const printer = await t.printers.get(printerId);
    if (printer === null) throw new Error('No printer');
    await t.printers.updateRuntime(printerId, { ...printer, plateCleared: false });
    await t.farm.reload(printerId);
    t.clock.advance(1_000);
    const run = await t.runs.create({
      printerId,
      printerName: name,
      versionId: plate.versionId,
      source: 'manager',
      startedBy: null,
      path: 'wand-clips.gcode',
      state: 'printing',
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
      allocation: [
        { orderId: null, partId: plate.clipA, count: 4 },
        { orderId: null, partId: plate.clipB, count: 2 },
      ],
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
    return run.id;
  }

  it('two runs waiting on one printer get a message each, and each answers its own run', async () => {
    const first = await waitingForNumbers();
    const firstMessage = asked(SOCKS, first.name);
    const second = await anotherRun(first.printerId, first.name);
    await announce(event('print_finished', first.printerId, first.name));
    expect((await press(SOCKS, clearButtonData('some', second))).text).toBe(
      'Cleared. The number of rejects is still needed.',
    );
    await flushUntil(() => asked(SOCKS, first.name) !== firstMessage, 'the second question');
    const secondMessage = asked(SOCKS, first.name);
    expect(shown(SOCKS, firstMessage).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(first.runId) }],
    ]);
    expect(shown(SOCKS, secondMessage).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(second) }],
    ]);
    await pressOn(SOCKS, secondMessage?.messageId, detailsButtonData(second));
    await pressOn(SOCKS, secondMessage?.messageId, stepButtonData(second, 0, 1));
    await pressOn(SOCKS, secondMessage?.messageId, stepButtonData(second, 1, 0));
    expect((await t.runs.get(second))?.rejects).toEqual({ [plate.clipA]: 1 });
    expect((await t.runs.get(first.runId))?.details).toBe('needs_details');
    expect(shown(SOCKS, firstMessage).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(first.runId) }],
    ]);
  });

  it('the note of the clear on "print finished" leaves the question about the same run its button', async () => {
    const { runId, name } = await waitingForNumbers();
    const finished = sentTo(SOCKS).findLast(
      (message) => message.text === `${name}: print finished`,
    );
    // The clear's note can land after the question was sent: the event stream does not wait for it.
    await host.finish(String(SOCKS), finished?.messageId ?? 0, runId, {
      what: 'some_rejected',
      who: 'socks',
    });
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([
      [{ text: '🗑 Rejects…', data: detailsButtonData(runId) }],
    ]);
  });

  it('a number typed as a reply to the message fills its run, part by part', async () => {
    const { runId, name } = await waitingForNumbers({ [plate.clipA]: 1 });
    const message = asked(SOCKS, name);
    await typeReply(SOCKS, '2', message?.messageId);
    expect(shown(SOCKS, message).rows).toEqual(asking(runId, clipB(), cleared));
    await typeReply(SOCKS, '1', message?.messageId);
    await waitFor(() => lastSent(SOCKS)?.text === 'Saved, 3 rejected.', 'the answer');
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 2, [plate.clipB]: 1 });
    expect(shown(SOCKS, message).rows).toEqual([]);
  });

  it('a reply out of range says so, and a reply in a group counts for whoever wrote it', async () => {
    const { runId, name, printerId } = await waitingForNumbers();
    await announce(event('run_needs_details', printerId, name));
    await flushUntil(() => asked(GROUP, name) !== undefined, 'the question in the group');
    const message = asked(GROUP, name);
    await typeReply(GROUP, '7', message?.messageId, { chatType: 'group', fromId: TIGER });
    expect(lastSent(GROUP)).toMatchObject({ text: 'Type a number from 0 to 4.' });
    await typeReply(GROUP, '3', message?.messageId, { chatType: 'group', fromId: TIGER });
    expect(shown(GROUP, message).rows).toEqual(asking(runId, clipB(), cleared));
  });
});
