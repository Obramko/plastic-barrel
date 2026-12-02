import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import {
  autoButtonData,
  type ControlHost,
  clearButtonData,
  detailsButtonData,
  detailsRunOf,
  EventsClient,
  type FarmEvent,
  Notifier,
  spoolButtonData,
  spoolKeptButtonData,
  stepButtonData,
  stepperButtonData,
  switchOffButtonData,
  waitingRunsOf,
} from '@plastic-barrel/channel-kit';
import { rectangleBed } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBot } from './bot.ts';
import { notifierOutbox } from './clear-buttons.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';

let t: TestApp;
let telegram: FakeTelegram;
let bot: Bot;
let notifier: Notifier;
let events: EventsClient;
let host: ControlHost;
let makeNotifier: () => Notifier;
/** The bot's clock, which a test moves to let a stepper's hour pass. */
let botNow = new Date('2026-11-08T10:00:00Z');
const errors: unknown[] = [];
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
  options: { chatType?: 'private' | 'group'; fromId?: number; text?: string } = {},
): Promise<{ text: string | null; alert: boolean }> {
  const message = lastSent(chatId);
  const id = telegram.press(chatId, message?.messageId ?? 1, data, options);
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
  makeNotifier = () =>
    new Notifier({
      links,
      ...notifierOutbox(bot.api),
      waitingRuns: waitingRunsOf(client),
      detailsRun: detailsRunOf(client),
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
          { text: 'Cleared', data: clearButtonData('c', runId) },
          { text: 'Cleared, repeat', data: clearButtonData('r', runId) },
          { text: 'Rejects…', data: clearButtonData('x', runId) },
        ],
      ],
    });
    // Luna may clear but not start prints, so there is no repeat.
    expect(shown(LUNA)).toEqual({
      text: `${name}: друк завершено`,
      rows: [
        [
          { text: 'Знято', data: clearButtonData('c', runId) },
          { text: 'Брак…', data: clearButtonData('x', runId) },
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
        { text: `${first}: Cleared`, data: clearButtonData('c', mittens.runId) },
        { text: `${first}: Cleared, repeat`, data: clearButtonData('r', mittens.runId) },
        { text: `${first}: Rejects…`, data: clearButtonData('x', mittens.runId) },
      ],
      [
        { text: `${second}: Cleared`, data: clearButtonData('c', whiskers.runId) },
        { text: `${second}: Cleared, repeat`, data: clearButtonData('r', whiskers.runId) },
        { text: `${second}: Rejects…`, data: clearButtonData('x', whiskers.runId) },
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
    expect(Buffer.byteLength(stepperButtonData('e', run))).toBeLessThan(64);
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
          { text: `${second}: Cleared`, data: clearButtonData('c', whiskers.runId) },
          { text: `${second}: Cleared, repeat`, data: clearButtonData('r', whiskers.runId) },
          { text: `${second}: Rejects…`, data: clearButtonData('x', whiskers.runId) },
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
          { text: 'All rejected', data: clearButtonData('all', runId) },
          { text: 'Some rejected', data: clearButtonData('some', runId) },
        ],
        // The run has no parts to count, so there is no stepper and no Done.
        [{ text: 'Back', data: stepperButtonData('b', runId) }],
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

describe('the rejects stepper', () => {
  let plate: Awaited<ReturnType<typeof clipPlate>>;
  beforeAll(async () => {
    plate = await clipPlate();
  });

  const stepper = (runId: string, counts: [number, number], options: { done?: boolean } = {}) => [
    [
      { text: 'All rejected', data: clearButtonData('all', runId) },
      { text: 'Some rejected', data: clearButtonData('some', runId) },
    ],
    [
      { text: `Feather clip A: ${counts[0]}/4`, data: stepperButtonData('n', runId) },
      { text: '−', data: stepButtonData(runId, 0, '-') },
      { text: '+', data: stepButtonData(runId, 0, '+') },
    ],
    [
      { text: `Feather clip B: ${counts[1]}/2`, data: stepperButtonData('n', runId) },
      { text: '−', data: stepButtonData(runId, 1, '-') },
      { text: '+', data: stepButtonData(runId, 1, '+') },
    ],
    [
      ...(options.done === false ? [] : [{ text: 'Done', data: stepperButtonData('d', runId) }]),
      { text: 'Back', data: stepperButtonData('b', runId) },
    ],
  ];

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

  it('Rejects… shows All rejected, Some rejected and the stepper', async () => {
    const { runId, name } = await opened();
    const answer = await press(SOCKS, clearButtonData('x', runId));
    expect(answer.text).toBeNull();
    expect(shown(SOCKS)).toEqual({ text: `${name}: print finished`, rows: stepper(runId, [0, 0]) });
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('the stepper starts from the excluded clips', async () => {
    const { runId } = await opened({ [plate.clipA]: 1 });
    await press(SOCKS, clearButtonData('x', runId));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [1, 0]));
    // The printer skipped it, so it cannot be taken back.
    await press(SOCKS, stepButtonData(runId, 0, '-'));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [1, 0]));
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('plus and minus stay between 0 and the yield', async () => {
    const { runId } = await opened();
    await press(SOCKS, clearButtonData('x', runId));
    await press(SOCKS, stepButtonData(runId, 0, '-'));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [0, 0]));
    for (let i = 0; i < 6; i++) await press(SOCKS, stepButtonData(runId, 0, '+'));
    for (let i = 0; i < 3; i++) await press(SOCKS, stepButtonData(runId, 1, '+'));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [4, 2]));
    await press(SOCKS, stepButtonData(runId, 1, '-'));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [4, 1]));
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('Done sends the numbers', async () => {
    const { printerId, runId, name } = await opened({ [plate.clipA]: 1 });
    await press(SOCKS, clearButtonData('x', runId));
    await press(SOCKS, stepButtonData(runId, 0, '+'));
    await press(SOCKS, stepButtonData(runId, 1, '+'));
    const answer = await press(SOCKS, stepperButtonData('d', runId));
    expect(answer.text).toBe('Cleared, 3 rejected.');
    expect(await isCleared(printerId)).toBe(true);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 2, [plate.clipB]: 1 });
    expect(shown(SOCKS)).toEqual({
      text: `${name}: print finished ✓ cleared by socks, 3 rejected`,
      rows: [],
    });
  });

  it('Back returns to the first buttons', async () => {
    const { runId } = await opened();
    await press(SOCKS, clearButtonData('x', runId));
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

  it('a press after a restart reopens the stepper from the run', async () => {
    const { runId } = await opened({ [plate.clipA]: 1 });
    const message = lastSent(SOCKS);
    await press(SOCKS, clearButtonData('x', runId));
    await press(SOCKS, stepButtonData(runId, 0, '+'));
    await press(SOCKS, stepButtonData(runId, 0, '+'));
    expect(shown(SOCKS).rows).toEqual(stepper(runId, [3, 0]));
    // A restart and an hour later: the notifier and the stepper's counts are forgotten.
    const old = notifier;
    notifier = makeNotifier();
    botNow = new Date(botNow.getTime() + 2 * 3_600_000);
    try {
      await press(SOCKS, stepButtonData(runId, 1, '+'));
      // Opened again from the run's numbers; the press itself is not applied.
      expect(shown(SOCKS, message).rows).toEqual(stepper(runId, [1, 0]));
      await press(SOCKS, stepButtonData(runId, 1, '+'));
      expect(shown(SOCKS, message).rows).toEqual(stepper(runId, [1, 1]));
    } finally {
      notifier = old;
    }
    await press(SOCKS, clearButtonData('c', runId));
  });

  it('opens for anyone who may operate, and refuses the stepper and All rejected without prints.reject', async () => {
    const { printerId, runId } = await opened();
    const open = await press(GROUP, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(open.text).toBeNull();
    expect(shown(GROUP).rows).toEqual(stepper(runId, [0, 0]));
    const refusal = 'Ваш акаунт не має права вказувати брак.';
    for (const data of [
      stepButtonData(runId, 0, '+'),
      stepperButtonData('d', runId),
      clearButtonData('all', runId),
    ]) {
      const answer = await press(GROUP, data, { chatType: 'group', fromId: LUNA });
      expect(answer.text).toBe(refusal);
    }
    expect(shown(GROUP).rows).toEqual(stepper(runId, [0, 0]));
    expect(await isCleared(printerId)).toBe(false);
    // Some rejected gives no number and stays with printers.operate.
    const some = await press(GROUP, clearButtonData('some', runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(some.text).toBe('Знято. Кількість браку ще треба вказати.');
    expect(await isCleared(printerId)).toBe(true);
  });

  it('a pressed stepper by someone who may not operate is refused at once', async () => {
    const { printerId, runId } = await opened();
    const answer = await press(GROUP, clearButtonData('x', runId), {
      chatType: 'group',
      fromId: PUMPKIN,
    });
    expect(answer.text).toBe('Your account cannot clear plates or confirm checks.');
    expect(
      shown(GROUP)
        .rows.flat()
        .map((button) => button.data),
    ).toContain(clearButtonData('x', runId));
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
    expect(shown(SOCKS).rows).toEqual(stepper(waiting.runId, [0, 0]));
    await press(SOCKS, clearButtonData('c', waiting.runId));
  });

  it('a plate with too many parts for the keyboard offers only the two answers', async () => {
    const name = cat();
    const many: Record<string, number> = {};
    for (let index = 0; index < 21; index++) {
      many[(await t.parts.create(`Cat toy part ${index}`)).id] = 1;
    }
    const version = await t.plates.addVersion(plate.plateId, {
      yields: many,
      slots: [{ slot: 0, filamentProfileId: plate.filamentId, grams: 12 }],
      bedTempC: 60,
      durationS: 3600,
    });
    const waiting = await waitingPlate(name, { versionId: version.id, yields: many });
    await announce(event('print_finished', waiting.printerId, name));
    const answer = await press(SOCKS, clearButtonData('x', waiting.runId));
    expect(answer.text).toBe(
      'Too many parts to count here. Enter the numbers in the app, or answer All rejected or Some rejected.',
    );
    expect(shown(SOCKS).rows).toEqual([
      [
        { text: 'All rejected', data: clearButtonData('all', waiting.runId) },
        { text: 'Some rejected', data: clearButtonData('some', waiting.runId) },
      ],
      [{ text: 'Back', data: stepperButtonData('b', waiting.runId) }],
    ]);
    await press(SOCKS, clearButtonData('c', waiting.runId));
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

  /** The rows of the stepper for a run cleared already: the parts, then Done and Back. */
  const stepper = (runId: string, counts: [number, number]) => [
    [
      { text: `Feather clip A: ${counts[0]}/4`, data: stepperButtonData('n', runId) },
      { text: '−', data: stepButtonData(runId, 0, '-') },
      { text: '+', data: stepButtonData(runId, 0, '+') },
    ],
    [
      { text: `Feather clip B: ${counts[1]}/2`, data: stepperButtonData('n', runId) },
      { text: '−', data: stepButtonData(runId, 1, '-') },
      { text: '+', data: stepButtonData(runId, 1, '+') },
    ],
    [
      { text: 'Done', data: stepperButtonData('e', runId) },
      { text: 'Back', data: stepperButtonData('b', runId) },
    ],
  ];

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

  /** Presses a button under the question in the chat. */
  const pressUnder = async (
    chatId: number,
    name: string,
    data: string,
    options: { chatType?: 'private' | 'group'; fromId?: number } = {},
  ) => {
    const message = asked(chatId, name);
    const id = telegram.press(chatId, message?.messageId ?? 1, data, options);
    await waitFor(() => telegram.handled(id), `the bot to handle ${data}`);
    return telegram.answers.find((a) => a.id === id)?.text ?? null;
  };

  it('carries Rejects…, which opens the stepper with the parts of the run', async () => {
    const { runId, name } = await waitingForNumbers({ [plate.clipA]: 1 });
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([
      [{ text: 'Rejects…', data: detailsButtonData(runId) }],
    ]);
    expect(await pressUnder(SOCKS, name, detailsButtonData(runId))).toBeNull();
    // The plate is cleared, so All rejected and Some rejected are gone; the skipped clip stays.
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual(stepper(runId, [1, 0]));
    await pressUnder(SOCKS, name, stepperButtonData('b', runId));
    expect(shown(SOCKS, asked(SOCKS, name)).rows).toEqual([
      [{ text: 'Rejects…', data: detailsButtonData(runId) }],
    ]);
  });

  it('Done gives the run its numbers and closes the question', async () => {
    const { runId, name } = await waitingForNumbers({ [plate.clipA]: 1 });
    await pressUnder(SOCKS, name, detailsButtonData(runId));
    await pressUnder(SOCKS, name, stepButtonData(runId, 0, '+'));
    await pressUnder(SOCKS, name, stepButtonData(runId, 1, '+'));
    expect(await pressUnder(SOCKS, name, stepperButtonData('e', runId))).toBe('Saved, 3 rejected.');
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
    await pressUnder(SOCKS, name, detailsButtonData(runId));
    await pressUnder(SOCKS, name, stepButtonData(runId, 0, '+'));
    const web = await t.app.inject({
      method: 'PUT',
      url: `/api/print-runs/${runId}/rejects`,
      cookies: { pb_session: admin },
      payload: { rejects: { [plate.clipB]: 2 } },
    });
    expect(web.statusCode).toBe(200);
    const given = 'The number of rejects is already entered.';
    expect(await pressUnder(SOCKS, name, stepperButtonData('e', runId))).toBe(given);
    expect(await pressUnder(SOCKS, name, detailsButtonData(runId))).toBe(given);
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipB]: 2 });
  });

  it('in a group, works for a linked person who may report rejects and no one else', async () => {
    const { runId, name, printerId } = await waitingForNumbers();
    // A group chat hears of it when its routing sends it the dispatcher's notifications.
    await announce(event('run_needs_details', printerId, name));
    await flushUntil(() => asked(GROUP, name) !== undefined, 'the question in the group');
    expect(shown(GROUP, asked(GROUP, name)).rows).toEqual([
      [{ text: 'Rejects…', data: detailsButtonData(runId) }],
    ]);
    const refused = await pressUnder(GROUP, name, detailsButtonData(runId), {
      chatType: 'group',
      fromId: LUNA,
    });
    expect(refused).toBe('Ваш акаунт не має права вказувати брак.');
    await pressUnder(GROUP, name, detailsButtonData(runId), { chatType: 'group', fromId: TIGER });
    expect(shown(GROUP, asked(GROUP, name)).rows).toEqual(stepper(runId, [0, 0]));
    const done = await pressUnder(GROUP, name, stepperButtonData('e', runId), {
      chatType: 'group',
      fromId: TIGER,
    });
    expect(done).toBe('Saved, 0 rejected.');
    expect((await t.runs.get(runId))?.details).toBeNull();
  });
});
