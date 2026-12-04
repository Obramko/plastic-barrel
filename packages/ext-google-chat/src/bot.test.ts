import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { LinkCache } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GoogleChatBot } from './bot.ts';
import { ChatApi } from './chat-api.ts';
import type { CardButton, ChatEvent, ChatMessage } from './chat-types.ts';
import { COMMAND_IDS } from './commands.ts';
import { EventAddress } from './config.ts';
import { FakeChat } from './fake-chat.ts';

let t: TestApp;
let chat: FakeChat;
let client: ReturnType<typeof createPlasticBarrelClient>;
let admin: string;
let bot: GoogleChatBot;
let links: LinkCache;
let nextUser = 300;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('tabby', 'purr-purr', ['admin']);
  admin = await t.login('tabby', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'google-chat',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token: token.json().token });
  chat = await FakeChat.start();
  for (const name of ['Tiger', 'Luna', 'Mittens']) {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { adapter: 'moonraker', name, baseUrl: 'http://127.0.0.1:9', apiKey: 'cat-key' },
    });
    expect(created.statusCode).toBe(201);
  }
});

afterAll(async () => {
  await chat?.stop();
  await t?.close();
});

beforeEach(async () => {
  await setPublicUrl('https://farm.catfarm.example');
  links = new LinkCache(client, 0, 'google-chat');
  bot = new GoogleChatBot({
    client,
    links,
    chat: new ChatApi({
      root: chat.url,
      tokens: { get: async () => 'ya29.test', invalidate: () => {} },
      gapMs: 0,
    }),
    address: new EventAddress(client, 0),
    clock: t.clock,
    offerPollMs: 20,
    onError: (error) => {
      throw error;
    },
  });
});

afterEach(async () => {
  await bot.stop();
});

async function setPublicUrl(publicUrl: string): Promise<void> {
  const response = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { publicUrl },
  });
  expect(response.statusCode).toBe(200);
}

/** A new person with a farm account and a direct message with the bot that is not linked yet. */
async function person(roles = ['viewer']) {
  const n = nextUser++;
  const username = `kitten${n}`;
  const user = await t.createUser(username, 'meow-meow', roles);
  const cookie = await t.login(username, 'meow-meow');
  return { n, username, userId: user.id, cookie, space: `spaces/AAAA${n}`, actor: `users/${n}` };
}

function dm(
  who: { space: string; actor: string },
  message: ChatMessage | null,
  type = 'MESSAGE',
  locale = 'en',
): ChatEvent {
  return {
    type,
    eventTime: '2026-11-17T08:00:00.000Z',
    user: { name: who.actor, displayName: 'Ginger', type: 'HUMAN' },
    space: { name: who.space, spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true },
    common: { userLocale: locale },
    ...(message === null ? {} : { message }),
  };
}

const say = (text: string): ChatMessage => ({ text, argumentText: text });

function connectButton(answer: ChatMessage | null): CardButton | undefined {
  const widgets = answer?.cardsV2?.[0]?.card.sections.flatMap((section) => section.widgets) ?? [];
  return widgets.flatMap((widget) => ('buttonList' in widget ? widget.buttonList.buttons : []))[0];
}

async function code(cookie: string): Promise<string> {
  const response = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'google-chat' },
  });
  return response.json().code;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

describe('linking a direct message', () => {
  it('answers someone it does not know with a button that connects them', async () => {
    const ginger = await person();
    const answer = await bot.handle(dm(ginger, say('hello')));
    expect(answer?.text).toBe('I don’t know who you are on the farm yet.');
    const button = connectButton(answer);
    expect(button?.text).toBe('Connect to the farm');
    const url =
      button !== undefined && 'openLink' in button.onClick ? button.onClick.openLink.url : '';
    expect(url).toMatch(/^https:\/\/farm\.catfarm\.example\/connect\/[A-Za-z0-9_-]+$/);
    const offer = await t.app.inject({
      method: 'GET',
      url: `/api/channel-links/offers/${url.split('/').at(-1)}`,
      cookies: { pb_session: ginger.cookie },
    });
    expect(offer.json()).toMatchObject({ channel: 'google-chat', chatKind: 'private' });
  });

  it('says Done in the chat once the person accepts, naming the printers they see', async () => {
    const ginger = await person();
    const answer = await bot.handle(dm(ginger, say('hello')));
    const button = connectButton(answer);
    const url =
      button !== undefined && 'openLink' in button.onClick ? button.onClick.openLink.url : '';
    const accepted = await t.app.inject({
      method: 'POST',
      url: `/api/channel-links/offers/${url.split('/').at(-1)}/accept`,
      cookies: { pb_session: ginger.cookie },
    });
    expect(accepted.statusCode).toBe(200);
    await until(() => chat.messagesIn(ginger.space).length > 0, 'the Done message');
    expect(chat.messagesIn(ginger.space).map((message) => message.text)).toEqual([
      'Done. Notifications for Luna, Mittens and Tiger will come here.',
    ]);
    const link = await links.get(ginger.space);
    expect(link).toMatchObject({ userId: ginger.userId, chatKind: 'private', actor: ginger.actor });
  });

  it('links with /link CODE, typed or as a listed slash command', async () => {
    const ginger = await person();
    const typed = await bot.handle(dm(ginger, say(`/link ${await code(ginger.cookie)}`)));
    expect(typed?.text).toBe('Done. Notifications for Luna, Mittens and Tiger will come here.');
    expect((await links.get(ginger.space))?.actor).toBe(ginger.actor);

    const pumpkin = await person();
    const listed = await bot.handle(
      dm(pumpkin, {
        text: `/link ${await code(pumpkin.cookie)}`,
        slashCommand: { commandId: String(COMMAND_IDS.link) },
      }),
    );
    expect(listed?.text).toMatch(/^Done\./);
    expect((await links.get(pumpkin.space))?.userId).toBe(pumpkin.userId);
  });

  it('refuses a code it does not know and offers the button again', async () => {
    const ginger = await person();
    const answer = await bot.handle(dm(ginger, say('/link NOTACODE')));
    expect(answer?.text).toBe(
      'That code is unknown, used or expired. Create a new one in Plastic Barrel.',
    );
    expect(await links.get(ginger.space)).toBeNull();
  });

  it('unlinks with /unlink', async () => {
    const ginger = await person();
    await bot.handle(dm(ginger, say(`/link ${await code(ginger.cookie)}`)));
    const answer = await bot.handle(dm(ginger, say('/unlink')));
    expect(answer?.text).toBe('Unlinked. This chat gets no more notifications.');
    expect(await links.get(ginger.space)).toBeNull();
  });

  it('speaks Ukrainian to someone whose Chat is in Ukrainian, and names no printers they cannot see', async () => {
    const ginger = await person([]);
    const answer = await bot.handle(dm(ginger, say('привіт'), 'MESSAGE', 'uk'));
    expect(answer?.text).toBe('Я ще не знаю, хто ви на фермі.');
    expect(connectButton(answer)?.text).toBe('Під’єднатися до ферми');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: ginger.cookie },
      payload: { language: 'uk' },
    });
    const linked = await bot.handle(
      dm(ginger, say(`/link ${await code(ginger.cookie)}`), 'MESSAGE', 'uk'),
    );
    expect(linked?.text).toBe('Готово. Сповіщення приходитимуть сюди.');
  });

  it('greets someone who adds the bot, and has no button while the farm has no public address', async () => {
    await setPublicUrl('');
    const ginger = await person();
    const answer = await bot.handle(dm(ginger, null, 'ADDED_TO_SPACE'));
    expect(answer?.text).toMatch(/^I don’t know who you are on the farm yet\. The farm’s public/);
    expect(answer?.text).toContain('/link CODE');
    expect(connectButton(answer)).toBeUndefined();
  });

  it('answers a linked chat with help', async () => {
    const ginger = await person();
    await bot.handle(dm(ginger, say(`/link ${await code(ginger.cookie)}`)));
    const answer = await bot.handle(dm(ginger, say('hello')));
    expect(answer?.text).toBe(
      'I send notifications from your Plastic Barrel farm to this chat. Type / to see my commands. To stop the notifications, send /unlink.',
    );
  });
});

/** An event in the space "Cat farm", from `who`. */
function inSpace(
  who: { actor: string },
  message: ChatMessage | null,
  type = 'MESSAGE',
  space = 'spaces/AAAAcatfarm',
): ChatEvent {
  return {
    type,
    eventTime: '2026-11-17T08:00:00.000Z',
    user: { name: who.actor, displayName: 'Tabby', type: 'HUMAN' },
    space: { name: space, spaceType: 'SPACE', displayName: 'Cat farm' },
    common: { userLocale: 'en' },
    ...(message === null ? {} : { message }),
  };
}

function openLinkOf(button: CardButton | undefined): string {
  return button !== undefined && 'openLink' in button.onClick ? button.onClick.openLink.url : '';
}

describe('linking a space', () => {
  it('offers to connect the space when someone adds the bot, and links it as a group with its name', async () => {
    const tabby = await person(['admin']);
    const space = `spaces/AAAAroom${tabby.n}`;
    const answer = await bot.handle(inSpace(tabby, null, 'ADDED_TO_SPACE', space));
    expect(answer?.text).toBe('Connect this space to the farm.');
    const button = connectButton(answer);
    expect(button?.text).toBe('Connect');
    const token = openLinkOf(button).split('/').at(-1);
    const offer = await t.app.inject({
      method: 'GET',
      url: `/api/channel-links/offers/${token}`,
      cookies: { pb_session: tabby.cookie },
    });
    expect(offer.json()).toMatchObject({
      channel: 'google-chat',
      chatKind: 'group',
      title: 'Cat farm',
    });
    const accepted = await t.app.inject({
      method: 'POST',
      url: `/api/channel-links/offers/${token}/accept`,
      cookies: { pb_session: tabby.cookie },
    });
    expect(accepted.statusCode).toBe(200);
    await until(() => chat.messagesIn(space).length > 0, 'the Done message');
    expect(chat.messagesIn(space)[0]?.text).toMatch(/^Done\./);
    expect(await links.get(space)).toMatchObject({
      chatKind: 'group',
      userId: tabby.userId,
      title: 'Cat farm',
    });
  });

  it('links a space with /link CODE, and leaves a press in a space it does not know alone', async () => {
    const tabby = await person(['admin']);
    const space = `spaces/AAAAroom${tabby.n}`;
    expect(await bot.handle(inSpace(tabby, say('hi'), 'CARD_CLICKED', space))).toBeNull();
    const answer = await bot.handle(
      inSpace(tabby, say(`/link ${await code(tabby.cookie)}`), 'MESSAGE', space),
    );
    expect(answer?.text).toMatch(/^Done\./);
    expect(await links.get(space)).toMatchObject({ chatKind: 'group', title: 'Cat farm' });
  });

  it('tells someone who pressed without a linked direct message, privately, how to connect', async () => {
    const tabby = await person(['admin']);
    const space = `spaces/AAAAroom${tabby.n}`;
    await bot.handle(inSpace(tabby, say(`/link ${await code(tabby.cookie)}`), 'MESSAGE', space));
    const ginger = await person(['operator']);
    const gingerDm = `spaces/AAAAdm${ginger.n}`;
    chat.directMessages.set(ginger.actor, gingerDm);
    const press: ChatEvent = {
      ...inSpace(
        ginger,
        { name: `${space}/messages/head`, thread: { name: `${space}/threads/day` } },
        'CARD_CLICKED',
        space,
      ),
      common: { userLocale: 'en', invokedFunction: 'pb', parameters: { data: 'dp:leaving' } },
    };
    expect(await bot.handle(press)).toBeNull();
    const [notice] = chat.messagesIn(space);
    expect(notice?.privateMessageViewer).toEqual({ name: ginger.actor });
    expect(notice?.thread?.name).toBe(`${space}/threads/day`);
    expect(notice?.text).toBe(
      'Connect your Google Chat to the farm, so the buttons here act for you.',
    );
    const button = notice?.cardsV2?.[0]?.card.sections[0]?.widgets.flatMap((widget) =>
      'buttonList' in widget ? widget.buttonList.buttons : [],
    )[0];
    expect(button?.text).toBe('Connect');
    const token = openLinkOf(button).split('/').at(-1);
    const offer = await t.app.inject({
      method: 'GET',
      url: `/api/channel-links/offers/${token}`,
      cookies: { pb_session: ginger.cookie },
    });
    expect(offer.json()).toMatchObject({ chatKind: 'private' });
    await t.app.inject({
      method: 'POST',
      url: `/api/channel-links/offers/${token}/accept`,
      cookies: { pb_session: ginger.cookie },
    });
    await until(() => chat.messagesIn(gingerDm).length > 0, 'the Done message');
    expect(await links.get(gingerDm)).toMatchObject({ actor: ginger.actor, chatKind: 'private' });

    const stranger = await person(['operator']);
    await bot.handle({ ...press, user: { name: stranger.actor, type: 'HUMAN' } });
    expect(chat.messagesIn(space).at(-1)?.text).toBe(
      'Connect your Google Chat to the farm: write to me in a direct message, then press the button again.',
    );
  });

  it('hands a press in a linked space to the linked handler with the presser', async () => {
    const tabby = await person(['admin']);
    const space = `spaces/AAAAroom${tabby.n}`;
    await bot.handle(inSpace(tabby, say(`/link ${await code(tabby.cookie)}`), 'MESSAGE', space));
    const ginger = await person(['operator']);
    await bot.handle(dm(ginger, say(`/link ${await code(ginger.cookie)}`)));
    const seen: Array<[string, string]> = [];
    bot.onLinked(async (_event, linked, _command, sender) => {
      seen.push([linked.address, sender.address]);
      return null;
    });
    await bot.handle({
      ...inSpace(ginger, { name: `${space}/messages/head` }, 'CARD_CLICKED', space),
      common: { invokedFunction: 'pb', parameters: { data: 'dp:leaving' } },
    });
    expect(seen).toEqual([[space, ginger.space]]);
  });
});
