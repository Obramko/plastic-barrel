import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { type ChannelLink, LinkCache } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CardButton, CardWidget, ChatEvent, ChatMessage } from './chat-types.ts';
import { presenceButtons, type SpaceNoted, SpacePresence } from './space-presence.ts';

// Monday 26 October 2026 on a farm in UTC; the test clock stands at 03:00, moved to 10:00 here.
// Ginger, an operator, and Pumpkin, who may only look, have linked their direct messages; the
// space "Cat farm" is linked as a group.
let t: TestApp;
let client: ReturnType<typeof createPlasticBarrelClient>;
let admin: string;
let token: string;
let links: LinkCache;
let presence: SpacePresence;
let noted: SpaceNoted[];
let locationId: string;
let gingerId: string;

const SPACE = 'spaces/AAAAcatfarm';
const GINGER = { space: 'spaces/AAAAginger', actor: 'users/1001' };
const PUMPKIN = { space: 'spaces/AAAApumpkin', actor: 'users/1002' };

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
    payload: { name: 'google-chat', permissions: ['channels.link', 'printers.view'] },
  });
  token = created.json().token as string;
  locationId = (await t.locations.list())[0]?.id ?? '';
  await link(SPACE, admin, 'group');
  await link(GINGER.space, await t.login('ginger', 'meow-meow'), 'private', GINGER.actor);
  await link(PUMPKIN.space, await t.login('pumpkin', 'prrr-prrr'), 'private', PUMPKIN.actor);
  t.clock.set(new Date('2026-10-26T10:00:00Z'));
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
}, 30_000);

afterAll(async () => {
  await t?.close();
});

beforeEach(() => {
  links = new LinkCache(client, 0, 'google-chat');
  noted = [];
  presence = new SpacePresence({
    client,
    clock: t.clock,
    onNoted: (one) => {
      noted.push(one);
    },
  });
});

async function chats(who: { space: string }): Promise<[ChannelLink, ChannelLink]> {
  const space = await links.get(SPACE);
  const sender = await links.get(who.space);
  if (space === null || sender === null) throw new Error('Not linked');
  return [space, sender];
}

/** A press in the space by `who` of the button with `data`, perhaps in a dialog with its inputs. */
async function press(
  who: { space: string; actor: string },
  data: string,
  dialog: { type?: string; inputs?: Record<string, string> } | null = null,
) {
  const event: ChatEvent = {
    type: 'CARD_CLICKED',
    user: { name: who.actor, type: 'HUMAN' },
    space: { name: SPACE, spaceType: 'SPACE' },
    common: {
      userLocale: 'en',
      invokedFunction: 'pb',
      parameters: { data },
      ...(dialog?.inputs === undefined
        ? {}
        : {
            formInputs: Object.fromEntries(
              Object.entries(dialog.inputs).map(([name, value]) => [
                name,
                { stringInputs: { value: [value] } },
              ]),
            ),
          }),
    },
    ...(dialog === null
      ? {}
      : { isDialogEvent: true, dialogEventType: dialog.type ?? 'SUBMIT_DIALOG' }),
  };
  const [space, sender] = await chats(who);
  return presence.press(event, space, sender, data);
}

function widgetsOf(answer: ChatMessage | null): CardWidget[] {
  const action = answer?.actionResponse?.dialogAction;
  if (action === undefined || !('dialog' in action)) return [];
  return action.dialog.body.sections.flatMap((section) => section.widgets);
}

function buttonsOf(widgets: CardWidget[]): CardButton[] {
  return widgets.flatMap((widget) => ('buttonList' in widget ? widget.buttonList.buttons : []));
}

function dataOf(button: CardButton | undefined): string {
  const action = button !== undefined && 'action' in button.onClick ? button.onClick.action : null;
  return action?.parameters?.find((parameter) => parameter.key === 'data')?.value ?? '';
}

async function changes(): Promise<Array<{ kind: string; until?: string; at?: string }>> {
  const response = await t.app.inject({
    method: 'GET',
    url: `/api/presence/changes?locationId=${locationId}&userId=${gingerId}`,
    cookies: { pb_session: admin },
  });
  return response.json();
}

describe('presence buttons in a space', () => {
  it('lists the buttons of spec 8.3, the ones that need a time opening a dialog', () => {
    const buttons = buttonsOf(presenceButtons('en', false));
    expect(buttons.map((button) => button.text)).toEqual([
      'Staying until…',
      'Coming…',
      'Break…',
      'Leaving now',
      'Not coming today',
      'More…',
    ]);
    const dialogs = buttons.map((button) =>
      'action' in button.onClick ? button.onClick.action.interaction === 'OPEN_DIALOG' : false,
    );
    expect(dialogs).toEqual([true, true, true, false, false, true]);
    expect(buttonsOf(presenceButtons('uk', false)).map((button) => button.text)).toEqual([
      'Буду до…',
      'Прийду…',
      'Перерва…',
      'Йду з ферми',
      'Сьогодні не прийду',
      'Ще…',
    ]);
  });

  it('Leaving now acts at once for whoever pressed, as /leaving does', async () => {
    const result = await press(GINGER, 'dp:leaving');
    expect(result).toEqual({ answer: null });
    expect((await changes()).find((change) => change.kind === 'leave_at')).toMatchObject({
      kind: 'leave_at',
      at: '2026-10-26T10:00:00.000Z',
    });
    expect(noted.map((one) => [one.sender.address, one.parsed.kind])).toEqual([
      [GINGER.space, 'leaving'],
    ]);
  });

  it('Staying until… offers times and a field, and Done notes the one chosen or typed', async () => {
    const dialog = await press(GINGER, 'dp:staying', { type: 'REQUEST_DIALOG' });
    const widgets = widgetsOf(dialog.answer);
    const choice = widgets.flatMap((widget) =>
      'selectionInput' in widget ? [widget.selectionInput] : [],
    )[0];
    expect(choice?.items.map((item) => [item.text, item.value])).toEqual([
      ['One more hour', '11:00'],
      ['Two more hours', '12:00'],
      ['Until 23:00', '23:00'],
    ]);
    expect(widgets.some((widget) => 'textInput' in widget)).toBe(true);
    expect(dataOf(buttonsOf(widgets)[0])).toBe('dps:staying');

    const chosen = await press(GINGER, 'dps:staying', { inputs: { choice: '12:00' } });
    expect(chosen.answer?.actionResponse?.dialogAction).toEqual({
      actionStatus: { statusCode: 'OK', userFacingMessage: 'Noted: you stay until 12:00.' },
    });
    expect((await changes()).find((change) => change.kind === 'stay_until')).toMatchObject({
      kind: 'stay_until',
      until: '2026-10-26T12:00:00.000Z',
    });
    const typed = await press(GINGER, 'dps:staying', {
      inputs: { choice: '12:00', time: '20:30' },
    });
    expect(typed.answer?.actionResponse?.dialogAction).toMatchObject({
      actionStatus: { userFacingMessage: 'Noted: you stay until 20:30.' },
    });
    const wrong = await press(GINGER, 'dps:staying', { inputs: { time: 'soon' } });
    expect(wrong.answer?.actionResponse?.dialogAction).toMatchObject({
      actionStatus: { statusCode: 'INVALID_ARGUMENT' },
    });
  });

  it('More… holds Dropping by…, Have time until… and Busy', async () => {
    const more = await press(GINGER, 'dp:more', { type: 'REQUEST_DIALOG' });
    const buttons = buttonsOf(widgetsOf(more.answer));
    expect(buttons.map((button) => [button.text, dataOf(button)])).toEqual([
      ['Dropping by…', 'dp:dropby'],
      ['Have time until…', 'dp:free'],
      ['Busy', 'dp:busy'],
    ]);
    const dropby = await press(GINGER, 'dp:dropby', { type: 'SUBMIT_DIALOG' });
    expect(dataOf(buttonsOf(widgetsOf(dropby.answer))[0])).toBe('dps:dropby');
    const coming = await press(GINGER, 'dps:dropby', { inputs: { time: '18:00-18:30' } });
    expect(coming.answer?.actionResponse?.dialogAction).toMatchObject({
      actionStatus: { userFacingMessage: 'Noted: you drop by from 18:00 to 18:30.' },
    });
    const busy = await press(GINGER, 'dp:busy', { type: 'SUBMIT_DIALOG' });
    expect(busy.answer?.actionResponse?.dialogAction).toMatchObject({
      actionStatus: { userFacingMessage: 'Noted: you are busy.' },
    });
  });

  it('Not coming today, from someone who may not clear plates, is refused to them alone', async () => {
    const result = await press(PUMPKIN, 'dp:skip');
    expect(result).toEqual({
      answer: null,
      notice: 'Your account cannot clear plates or confirm checks.',
    });
    expect(noted).toEqual([]);
  });

  it('asks which location when the space follows a farm of several', async () => {
    const attic = await t.locations.create({ name: 'Attic', timeZone: null });
    const dialog = await press(GINGER, 'dpl:leaving', { type: 'REQUEST_DIALOG' });
    const location = widgetsOf(dialog.answer).flatMap((widget) =>
      'selectionInput' in widget && widget.selectionInput.name === 'location'
        ? [widget.selectionInput]
        : [],
    )[0];
    expect(location?.items.map((item) => item.text)).toContain('Attic');
    const done = await press(GINGER, 'dps:leaving', {
      inputs: { location: attic.id, choice: 'now' },
    });
    expect(done.answer?.actionResponse?.dialogAction).toMatchObject({
      actionStatus: { userFacingMessage: 'Noted: you are leaving now (Attic).' },
    });
    expect(noted.at(-1)?.change).toMatchObject({ kind: 'leave_at' });
  });
});
