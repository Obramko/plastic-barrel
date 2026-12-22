import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import {
  ChannelRecord,
  clearButtonData,
  detailsButtonData,
  detailsRunOf,
  type FarmEvent,
  LinkCache,
  Notifier,
  repairButtonData,
  shiftEndButtonData,
  spoolButtonData,
  stepperButtonData,
  switchOffButtonData,
  waitingRunsOf,
} from '@plastic-barrel/channel-kit';
import { rectangleBed } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GoogleChatBot } from './bot.ts';
import { ChatApi } from './chat-api.ts';
import type { CardButton, CardWidget, ChatEvent, ChatMessage } from './chat-types.ts';
import { COMMAND_IDS } from './commands.ts';
import { EventAddress } from './config.ts';
import { DirectMessages } from './direct.ts';
import { FakeChat, type FakeMessage } from './fake-chat.ts';
import { ChatOutbox, notifierOutbox } from './outbox.ts';

let t: TestApp;
let fake: FakeChat;
let client: ReturnType<typeof createPlasticBarrelClient>;
let links: LinkCache;
let notifier: Notifier<string>;
let bot: GoogleChatBot;
let outbox: ChatOutbox;
let token: string;
let record: ChannelRecord;
let admin: string;
const errors: unknown[] = [];

/** Ginger, an operator, writes to the bot in this direct message. */
const GINGER = { space: 'spaces/AAAAginger', actor: 'users/1001' };
/** Pumpkin may only look; Pumpkin's chat has notifications switched off. */
const PUMPKIN = { space: 'spaces/AAAApumpkin', actor: 'users/1002' };
let gingerId = '';

/** Printer names are unique on a farm, so every test gets cats of its own. */
const CATS = ['Mittens', 'Whiskers', 'Luna', 'Socks', 'Tiger', 'Biscuit', 'Nala', 'Pumpkin'];
let nextCat = 0;
const cat = () => `${CATS[nextCat % CATS.length]} ${++nextCat}`;

async function link(
  who: { space: string; actor: string },
  cookie: string,
  notify = true,
): Promise<void> {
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
      address: who.space,
      code: code.json().code,
      chatKind: 'private',
      actor: who.actor,
    },
  });
  expect(redeemed.statusCode).toBe(200);
  if (!notify) {
    const off = await t.app.inject({
      method: 'PATCH',
      url: `/api/channel-links/google-chat/${encodeURIComponent(who.space)}`,
      cookies: { pb_session: cookie },
      payload: { notify: false },
    });
    expect(off.statusCode).toBe(200);
  }
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tabby', 'purr-purr', ['admin']);
  admin = await t.login('tabby', 'purr-purr');
  gingerId = (await t.createUser('ginger', 'meow-meow', ['operator'])).id;
  await t.createUser('pumpkin', 'prrr-prrr', ['viewer']);
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'google-chat',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  token = created.json().token as string;
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { publicUrl: 'https://farm.catfarm.example' },
  });
  await link(GINGER, await t.login('ginger', 'meow-meow'));
  await link(PUMPKIN, await t.login('pumpkin', 'prrr-prrr'), false);
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  fake = await FakeChat.start();
}, 30_000);

beforeEach(() => {
  links = new LinkCache(client, 600_000, 'google-chat');
  const chat = new ChatApi({
    root: fake.url,
    tokens: { get: async () => 'ya29.test', invalidate: () => {} },
    gapMs: 0,
  });
  outbox = new ChatOutbox({ chat });
  record = new ChannelRecord({
    client,
    channel: 'google-chat',
    onError: (error) => errors.push(error),
  });
  notifier = new Notifier<string>({
    links,
    ...notifierOutbox(outbox),
    waitingRuns: waitingRunsOf(client),
    detailsRun: detailsRunOf(client),
    record,
    onError: (error) => errors.push(error),
  });
  const direct = new DirectMessages({
    client,
    outbox,
    clock: t.clock,
    publicUrl: async () => 'https://farm.catfarm.example',
    buttons: notifier,
    record,
    onError: (error) => errors.push(error),
  });
  bot = new GoogleChatBot({
    client,
    links,
    chat,
    address: new EventAddress(client, 0),
    clock: t.clock,
    onError: (error) => errors.push(error),
  });
  bot.onLinked((event, linked, command, sender) => direct.handle(event, linked, command, sender));
});

afterAll(async () => {
  await bot?.stop();
  await fake?.stop();
  await t?.close();
});

/** An event in Ginger's direct message. */
function dm(fields: Partial<ChatEvent>, who = GINGER): ChatEvent {
  return {
    type: 'MESSAGE',
    eventTime: '2026-11-17T08:00:00.000Z',
    user: { name: who.actor, displayName: 'Ginger', type: 'HUMAN' },
    space: { name: who.space, spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true },
    common: { userLocale: 'en' },
    ...fields,
  };
}

const say = (text: string, who = GINGER) =>
  bot.handle(dm({ message: { text, argumentText: text } }, who));

/** A click on the button with `data` under `message`, as Chat sends it. */
function click(
  message: FakeMessage | null,
  data: string,
  extra: Partial<ChatEvent> = {},
  parameters: Record<string, string> = {},
): Promise<ChatMessage | null> {
  const all = { data, ...parameters };
  return bot.handle(
    dm({
      type: 'CARD_CLICKED',
      ...(message === null
        ? {}
        : { message: { ...message, sender: { name: 'users/app', type: 'BOT' } } }),
      action: {
        actionMethodName: 'pb',
        parameters: Object.entries(all).map(([key, value]) => ({ key, value })),
      },
      common: { userLocale: 'en', invokedFunction: 'pb', parameters: all },
      ...extra,
    }),
  );
}

const messagesOf = (space: string) => fake.messagesIn(space);
const last = (space = GINGER.space) => {
  const message = messagesOf(space).at(-1);
  if (message === undefined) throw new Error('Nothing was sent');
  return message;
};

/** The buttons of a message, row by row, as text and data. */
function rows(
  message: ChatMessage | null | undefined,
): Array<Array<{ text: string; data: string }>> {
  const widgets: CardWidget[] =
    message?.cardsV2?.flatMap((card) => card.card.sections.flatMap((section) => section.widgets)) ??
    [];
  return widgets.flatMap((widget) =>
    'buttonList' in widget ? [widget.buttonList.buttons.map(buttonOf)] : [],
  );
}

function buttonOf(button: CardButton): { text: string; data: string } {
  const action = 'action' in button.onClick ? button.onClick.action : null;
  return {
    text: button.text,
    data: action?.parameters?.find((parameter) => parameter.key === 'data')?.value ?? '',
  };
}

/** A plate version that makes four feather clips A and two clips B. */
async function clipPlate(): Promise<{ versionId: string; clipA: string; clipB: string }> {
  const tower = await t.models.createModel({
    vendor: 'Whisker Works',
    name: `Cat Tower ${cat()}`,
    bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
  });
  const { id: profileId } = await t.models.createProfile({
    modelId: tower.id,
    name: 'Cat Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  const { id: clipA } = await t.parts.create(`Feather clip A ${cat()}`);
  const { id: clipB } = await t.parts.create(`Feather clip B ${cat()}`);
  const { id: pla } = await t.colours.createProfile({
    name: `Cat PLA ${cat()}`,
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
  return { versionId: version.id, clipA, clipB };
}

/** A printer that waits to be cleared, with the run that ended on it. */
async function waitingPlate(
  name: string,
  made: { versionId: string; yields: Record<string, number> } | null = null,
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
    source: made === null ? 'external' : 'manager',
    startedBy: null,
    path: 'wand-handles.gcode',
    state: 'printing',
    yields: made?.yields ?? {},
    allocation: Object.entries(made?.yields ?? {}).map(([partId, count]) => ({
      orderId: null,
      partId,
      count,
    })),
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
  });
  await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
  return { printerId: printer.id, runId: run.id };
}

function event(kind: string, printerId: string, printerName: string, reason?: string): FarmEvent {
  return {
    id: crypto.randomUUID(),
    kind,
    printerId,
    printerName,
    ...(reason === undefined ? {} : { reason }),
    createdAt: '2026-11-17T04:00:00.000Z',
  };
}

/** Pushes the events as one message to every chat and sends it now. */
async function announce(...pushed: FarmEvent[]): Promise<void> {
  for (const one of pushed) await notifier.push(one);
  await notifier.stop();
}

const isCleared = async (printerId: string) =>
  (await t.printers.get(printerId))?.plateCleared === true;

describe('notifications in a direct message', () => {
  it('groups notifications into one message with a card of named buttons', async () => {
    const [first, second] = [cat(), cat()];
    const one = await waitingPlate(first);
    const two = await waitingPlate(second);
    const before = messagesOf(GINGER.space).length;
    await announce(
      event('print_finished', one.printerId, first),
      event('print_finished', two.printerId, second),
    );
    expect(messagesOf(GINGER.space)).toHaveLength(before + 1);
    const sent = last();
    expect(sent.text).toBe(`2 notifications:\n${first}: print finished\n${second}: print finished`);
    expect(rows(sent)).toEqual([
      [
        { text: `${first}: Cleared`, data: clearButtonData('c', one.runId) },
        { text: `${first}: Cleared, repeat`, data: clearButtonData('r', one.runId) },
        { text: `${first}: Rejects…`, data: clearButtonData('x', one.runId) },
      ],
      [
        { text: `${second}: Cleared`, data: clearButtonData('c', two.runId) },
        { text: `${second}: Cleared, repeat`, data: clearButtonData('r', two.runId) },
        { text: `${second}: Rejects…`, data: clearButtonData('x', two.runId) },
      ],
    ]);
    // "Rejects…" opens a dialog rather than acting at once.
    const rejects = sent.cardsV2?.[0]?.card.sections[0]?.widgets[0];
    const button =
      rejects !== undefined && 'buttonList' in rejects ? rejects.buttonList.buttons[2] : undefined;
    expect(
      button !== undefined && 'action' in button.onClick && button.onClick.action.interaction,
    ).toBe('OPEN_DIALOG');
  });

  it('sends nothing to a chat whose notifications are switched off', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    expect(messagesOf(PUMPKIN.space)).toEqual([]);
  });

  it('Cleared clears the plate and updates the message in the answer, and the press is recorded', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const sent = last();
    // The record knows the message before the press names it.
    await record.whenIdle();
    const answer = await click(sent, clearButtonData('c', runId));
    expect(answer?.actionResponse?.type).toBe('UPDATE_MESSAGE');
    expect(answer?.text).toBe(`${name}: print finished ✓ cleared by ginger`);
    expect(answer?.cardsV2).toEqual([]);
    expect(await isCleared(printerId)).toBe(true);
    // The message itself was not edited through the API: the answer did it.
    expect(
      fake.requests.some(
        (request) => request.method === 'PATCH' && request.path.endsWith(sent.name),
      ),
    ).toBe(false);
    await record.whenIdle();
    expect(errors).toEqual([]);
    const presses = await t.database.db
      .selectFrom('channel_presses')
      .selectAll()
      .where('channel', '=', 'google-chat')
      .execute();
    expect(
      presses.some(
        (press) =>
          press.action === 'clear' && press.user_id === gingerId && press.message_id !== null,
      ),
    ).toBe(true);
    const recorded = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel', '=', 'google-chat')
      .where('ref', '=', sent.name)
      .executeTakeFirst();
    expect(recorded).toMatchObject({ address: GINGER.space });
  });

  it('Rejects… opens a dialog with the count of each part, and Done records them', async () => {
    const plate = await clipPlate();
    const name = cat();
    const { printerId, runId } = await waitingPlate(name, {
      versionId: plate.versionId,
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
    });
    await announce(event('print_finished', printerId, name));
    const sent = last();
    const dialog = await click(sent, clearButtonData('x', runId), {
      isDialogEvent: true,
      dialogEventType: 'REQUEST_DIALOG',
    });
    expect(dialog?.actionResponse?.type).toBe('DIALOG');
    const action = dialog?.actionResponse?.dialogAction;
    const body = action !== undefined && 'dialog' in action ? action.dialog.body : undefined;
    const widgets = body?.sections.flatMap((section) => section.widgets) ?? [];
    const inputs = widgets.flatMap((widget) =>
      'selectionInput' in widget ? [widget.selectionInput] : [],
    );
    expect(inputs.map((input) => input.items.length)).toEqual([5, 3]);
    expect(inputs[0]?.name).toBe(`rejects:${plate.clipA}`);
    expect(rows({ cardsV2: [{ cardId: 'd', card: body ?? { sections: [] } }] }).flat()).toEqual([
      { text: 'All rejected', data: clearButtonData('all', runId) },
      { text: 'Some rejected', data: clearButtonData('some', runId) },
      { text: 'Repair, all rejected', data: repairButtonData('p', runId) },
      { text: 'Done', data: stepperButtonData('d', runId) },
    ]);

    const closed = await click(null, stepperButtonData('d', runId), {
      isDialogEvent: true,
      dialogEventType: 'SUBMIT_DIALOG',
      common: {
        userLocale: 'en',
        invokedFunction: 'pb',
        parameters: { data: stepperButtonData('d', runId), message: sent.name },
        formInputs: {
          [`rejects:${plate.clipA}`]: { stringInputs: { value: ['1'] } },
          [`rejects:${plate.clipB}`]: { stringInputs: { value: ['9'] } },
        },
      },
    });
    expect(closed?.actionResponse).toEqual({
      type: 'DIALOG',
      dialogAction: {
        actionStatus: { statusCode: 'OK', userFacingMessage: expect.stringMatching(/3/) },
      },
    });
    expect(await isCleared(printerId)).toBe(true);
    // The dialog closed, so the message changed through the API, the count kept within the run.
    expect(fake.messages.get(sent.name)?.text).toBe(
      `${name}: print finished ✓ cleared by ginger, 3 rejected`,
    );
    expect(rows(fake.messages.get(sent.name))).toEqual([]);
  });

  it('Repair, all rejected opens one dialog of reasons and a note, and sends the printer to repair', async () => {
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const sent = last();
    const rejects = await click(sent, clearButtonData('x', runId), {
      isDialogEvent: true,
      dialogEventType: 'REQUEST_DIALOG',
    });
    const bodyOf = (answer: ChatMessage | null | undefined) => {
      const action = answer?.actionResponse?.dialogAction;
      return action !== undefined && 'dialog' in action ? action.dialog.body : { sections: [] };
    };
    expect(rows({ cardsV2: [{ cardId: 'd', card: bodyOf(rejects) }] }).flat()).toContainEqual({
      text: 'Repair, all rejected',
      data: repairButtonData('p', runId),
    });
    const inDialog = (data: string, formInputs = {}) =>
      click(null, data, {
        isDialogEvent: true,
        dialogEventType: 'SUBMIT_DIALOG',
        common: {
          userLocale: 'en',
          invokedFunction: 'pb',
          parameters: { data, message: sent.name },
          formInputs,
        },
      });
    const reasons = await inDialog(repairButtonData('p', runId));
    expect(reasons?.actionResponse?.type).toBe('DIALOG');
    const widgets = bodyOf(reasons).sections.flatMap((section) => section.widgets);
    const boxes = widgets.flatMap((widget) =>
      'selectionInput' in widget ? [widget.selectionInput] : [],
    );
    expect(boxes[0]?.type).toBe('CHECK_BOX');
    expect(boxes[0]?.items.map((item) => item.text)).toEqual([
      'Clogged nozzle',
      'Adhesion problem',
      'Extruder problem',
      'Mechanical problem',
      'Heating',
      'Sensor or probe',
      'Other',
    ]);
    const note = widgets.flatMap((widget) => ('textInput' in widget ? [widget.textInput] : []));
    expect(note).toHaveLength(1);

    // A note without Other ticked still counts: whoever wrote it meant Other.
    const closed = await inDialog(repairButtonData('d', runId), {
      [boxes[0]?.name ?? '']: { stringInputs: { value: ['clogged_nozzle'] } },
      [note[0]?.name ?? '']: { stringInputs: { value: ['cracked fan duct'] } },
    });
    expect(closed?.actionResponse?.dialogAction).toEqual({
      actionStatus: { statusCode: 'OK', userFacingMessage: expect.stringMatching(/repair/) },
    });
    expect(await isCleared(printerId)).toBe(true);
    const view = t.farm.view(printerId);
    expect(view?.mode).toBe('out_of_service');
    expect(view?.repair).toMatchObject({
      reasons: ['clogged_nozzle', 'other'],
      note: 'cracked fan duct',
    });
  });

  it('Rejects… under "say how many parts were rejected" asks the counts alone, and Done gives them', async () => {
    const plate = await clipPlate();
    const name = cat();
    const { printerId, runId } = await waitingPlate(name, {
      versionId: plate.versionId,
      yields: { [plate.clipA]: 4, [plate.clipB]: 2 },
    });
    await announce(event('print_finished', printerId, name));
    await click(last(), clearButtonData('some', runId));
    expect((await t.runs.get(runId))?.details).toBe('needs_details');
    await announce(event('run_needs_details', printerId, name));
    const sent = last();
    expect(sent.text).toBe(`${name}: say how many parts were rejected`);
    expect(rows(sent)).toEqual([[{ text: 'Rejects…', data: detailsButtonData(runId) }]]);
    const dialog = await click(sent, detailsButtonData(runId), {
      isDialogEvent: true,
      dialogEventType: 'REQUEST_DIALOG',
    });
    const action = dialog?.actionResponse?.dialogAction;
    const body = action !== undefined && 'dialog' in action ? action.dialog.body : undefined;
    // The plate is cleared already: no All rejected or Some rejected, only the counts and Done.
    expect(rows({ cardsV2: [{ cardId: 'd', card: body ?? { sections: [] } }] }).flat()).toEqual([
      { text: 'Done', data: stepperButtonData('e', runId) },
    ]);
    const submit = (count: string) =>
      click(null, stepperButtonData('e', runId), {
        isDialogEvent: true,
        dialogEventType: 'SUBMIT_DIALOG',
        common: {
          userLocale: 'en',
          invokedFunction: 'pb',
          parameters: { data: stepperButtonData('e', runId), message: sent.name },
          formInputs: { [`rejects:${plate.clipA}`]: { stringInputs: { value: [count] } } },
        },
      });
    const closed = await submit('1');
    expect(closed?.actionResponse?.dialogAction).toEqual({
      actionStatus: { statusCode: 'OK', userFacingMessage: 'Saved, 1 rejected.' },
    });
    const run = await t.runs.get(runId);
    expect(run?.details).toBeNull();
    expect(run?.rejects).toEqual({ [plate.clipA]: 1 });
    expect(fake.messages.get(sent.name)?.text).toBe(
      `${name}: say how many parts were rejected ✓ 1 rejected, counted by ginger`,
    );
    // Once the numbers are in, another Done says so and changes nothing.
    const again = await submit('2');
    expect(again?.actionResponse?.dialogAction).toEqual({
      actionStatus: {
        statusCode: 'OK',
        userFacingMessage: 'The number of rejects is already entered.',
      },
    });
    expect((await t.runs.get(runId))?.rejects).toEqual({ [plate.clipA]: 1 });
  });

  it('a refusal goes out as a message and leaves the buttons', async () => {
    const name = cat();
    const { printerId } = await waitingPlate(name);
    await announce(event('printer_warning', printerId, name, 'left_on'));
    const sent = last();
    expect(rows(sent)).toEqual([[{ text: 'Switch off', data: switchOffButtonData(printerId) }]]);
    const answer = await click(sent, switchOffButtonData(printerId));
    expect(answer).toBeNull();
    expect(last().name).not.toBe(sent.name);
    expect(rows(fake.messages.get(sent.name))).toHaveLength(1);
  });

  it('marks a closed line and takes its buttons off when the chat asks for marks', async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { closedMessages: 'mark' },
    });
    links.invalidate();
    const name = cat();
    const { printerId } = await waitingPlate(name);
    const runout = event('print_paused', printerId, name, 'runout');
    await announce(runout);
    const sent = last();
    expect(rows(sent)).toEqual([[{ text: 'Spool replaced', data: spoolButtonData(printerId) }]]);
    await notifier.close(runout.id, 'resumed');
    const marked = fake.messages.get(sent.name);
    expect(marked?.text).toMatch(new RegExp(`^${name}: .*✓`));
    expect(rows(marked)).toEqual([]);
  });
});

describe('presses in a space', () => {
  const SPACE = 'spaces/AAAAcatfarm';

  /** A press in the space by `who`, of the button with `data` under `message`. */
  function pressInSpace(message: FakeMessage, data: string, who: { actor: string }) {
    return bot.handle({
      type: 'CARD_CLICKED',
      eventTime: '2026-11-17T08:00:00.000Z',
      user: { name: who.actor, type: 'HUMAN' },
      space: { name: SPACE, spaceType: 'SPACE', displayName: 'Cat farm' },
      message: { ...message, sender: { name: 'users/app', type: 'BOT' } },
      common: { userLocale: 'en', invokedFunction: 'pb', parameters: { data } },
    });
  }

  it('acts for whoever pressed, and tells only them when it refuses', async () => {
    const code = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: admin },
      payload: { channel: 'google-chat' },
    });
    const linked = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        channel: 'google-chat',
        address: SPACE,
        code: code.json().code,
        chatKind: 'group',
        title: 'Cat farm',
      },
    });
    expect(linked.statusCode).toBe(200);
    links.invalidate();
    const name = cat();
    const { printerId, runId } = await waitingPlate(name);
    await announce(event('print_finished', printerId, name));
    const sent = last(SPACE);

    // Pumpkin may only look: the refusal is Pumpkin's alone, in the thread of the message.
    expect(await pressInSpace(sent, clearButtonData('c', runId), PUMPKIN)).toBeNull();
    const refusal = last(SPACE);
    expect(refusal.privateMessageViewer).toEqual({ name: PUMPKIN.actor });
    expect(refusal.thread?.name).toBe(sent.thread?.name);
    expect(await isCleared(printerId)).toBe(false);

    const answer = await pressInSpace(sent, clearButtonData('c', runId), GINGER);
    expect(answer?.text).toBe(`${name}: print finished ✓ cleared by ginger`);
    expect(await isCleared(printerId)).toBe(true);
  });
});

describe('commands in a space', () => {
  const ROOM = 'spaces/AAAAcattower';
  const STRANGER = { space: 'spaces/AAAAstranger', actor: 'users/1099' };

  const sayInRoom = (text: string, who: { actor: string }) =>
    bot.handle({
      type: 'MESSAGE',
      eventTime: '2026-11-17T08:00:00.000Z',
      user: { name: who.actor, type: 'HUMAN' },
      space: { name: ROOM, spaceType: 'SPACE', displayName: 'Cat tower' },
      message: { text, argumentText: text },
      common: { userLocale: 'en' },
    });

  beforeAll(async () => {
    const code = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: admin },
      payload: { channel: 'google-chat' },
    });
    const linked = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        channel: 'google-chat',
        address: ROOM,
        code: code.json().code,
        chatKind: 'group',
        title: 'Cat tower',
      },
    });
    expect(linked.statusCode).toBe(200);
  });

  it('points /quiet to the person’s own chat, since quiet hours are personal', async () => {
    await sayInRoom('/quiet', GINGER);
    expect(last(ROOM).text).toBe('Quiet hours are personal. Send /quiet in your own chat with me.');
  });

  it('asks someone without a direct message to connect it before /confirm', async () => {
    await sayInRoom('/confirm', STRANGER);
    expect(last(ROOM).text).toBe(
      'Connect your Google Chat to the farm: write to me in a direct message, then send the command again.',
    );
    await sayInRoom('/confirm', GINGER);
    expect(last(ROOM).text).toBe('No start waits for a confirmation.');
  });
});

describe('commands in a direct message', () => {
  it('answers /status typed, listed or as a quick command, through the API', async () => {
    const before = messagesOf(GINGER.space).length;
    expect(await say('/status')).toBeNull();
    expect(
      await bot.handle(
        dm({
          message: { text: '/status', slashCommand: { commandId: String(COMMAND_IDS.status) } },
        }),
      ),
    ).toBeNull();
    expect(
      await bot.handle(
        dm({
          type: 'APP_COMMAND',
          appCommandMetadata: { appCommandId: COMMAND_IDS.status, appCommandType: 'QUICK_COMMAND' },
        }),
      ),
    ).toBeNull();
    const answers = messagesOf(GINGER.space).slice(before);
    expect(answers).toHaveLength(3);
    for (const answer of answers)
      expect(answer.text).toMatch(/^Auto starts: off\nPrinters: offline \d+/);
  });

  it('answers /confirm with no start waiting', async () => {
    await say('/confirm');
    expect(last().text).toBe('No start waits for a confirmation.');
  });

  it('/quiet shows the buttons, and a press updates the message in the answer', async () => {
    await say('/quiet');
    const sent = last();
    expect(rows(sent)[0]?.map((button) => button.data)).toEqual(['q:60', 'q:180', 'q:m']);
    const answer = await click(sent, 'q:60');
    expect(answer?.actionResponse?.type).toBe('UPDATE_MESSAGE');
    expect(answer?.text).toMatch(/^Quiet until/);
    expect(
      rows(answer)
        .at(-1)
        ?.map((button) => button.data),
    ).toEqual(['q:off']);
    await click(sent, 'q:off');
  });

  it('asks for the time of /leaving and takes the press of an answer', async () => {
    await say('/leaving');
    const question = last();
    expect(question.text).toBe('When do you leave?');
    const answer = await click(question, rows(question)[0]?.[0]?.data ?? '');
    expect(answer?.actionResponse?.type).toBe('UPDATE_MESSAGE');
    expect(answer?.text).toBe('Noted: you are leaving now.');
    expect(answer?.cardsV2).toEqual([]);
  });

  it('takes a typed time after Other time…', async () => {
    await say('/staying');
    const question = last();
    const other = rows(question).find((row) => row[0]?.text === 'Other time…')?.[0];
    const prompt = await click(question, other?.data ?? '');
    expect(prompt?.text).toMatch(/23:00/);
    await say('23:30');
    expect(last().text).toBe('Noted: you stay until 23:30.');
  });

  it('opens a dialog for another time until when, and refuses one that is not a time', async () => {
    const location = '0b0f1e2a-1111-4222-8333-444455556666';
    const dialog = await click(last(), shiftEndButtonData(location, 'o'), {
      isDialogEvent: true,
      dialogEventType: 'REQUEST_DIALOG',
    });
    expect(dialog?.actionResponse?.type).toBe('DIALOG');
    const closed = await click(null, shiftEndButtonData(location, 'o'), {
      isDialogEvent: true,
      dialogEventType: 'SUBMIT_DIALOG',
      common: {
        userLocale: 'en',
        parameters: { data: shiftEndButtonData(location, 'o') },
        formInputs: { time: { stringInputs: { value: ['soon'] } } },
      },
    });
    expect(closed?.actionResponse?.dialogAction).toEqual({
      actionStatus: {
        statusCode: 'INVALID_ARGUMENT',
        userFacingMessage: 'That is not a time. Send it as 20:15.',
      },
    });
  });

  it('answers plain text with help', async () => {
    await say('hello');
    expect(last().text).toBe(
      'I send notifications from your Plastic Barrel farm to this chat. Type / to see my commands. To stop the notifications, send /unlink.',
    );
  });
});
