import {
  type ChannelLink,
  connectText,
  type Language,
  type LinkCache,
  languageOf,
  text,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { closeDialog } from './cards.ts';
import type { ChatApi } from './chat-api.ts';
import {
  type CardWithId,
  type ChatEvent,
  type ChatMessage,
  isDirectMessage,
} from './chat-types.ts';
import { appCommandOf, type Command, commandOf } from './commands.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The channel's name in the core's channel routes. */
export const CHANNEL = 'google-chat';
/** The events the bot answers; the rest are left alone. */
const HANDLED = new Set(['MESSAGE', 'ADDED_TO_SPACE', 'CARD_CLICKED', 'APP_COMMAND']);
/** How often the chats waiting for someone to accept a link offer are looked up. */
const OFFER_POLL_MS = 5_000;

export interface GoogleChatBotDeps {
  client: Client;
  /** The linked Google Chat spaces (`new LinkCache(client, ttl, 'google-chat')`). */
  links: LinkCache;
  /**
   * Sends what the bot says outside an answer to an event, such as "Done" after a link offer, and
   * finds a presser's direct message.
   */
  chat: Pick<ChatApi, 'create' | 'findDirectMessage'>;
  /** The farm's public address, which the button to connect opens a page of. */
  address: { publicUrl(): Promise<string | null> };
  clock: Clock;
  /** How often to look for accepted link offers, in ms; five seconds by default. */
  offerPollMs?: number;
  onError: (error: unknown) => void;
}

/**
 * What the bot does in a linked chat besides `/link` and `/unlink`. It answers the event
 * synchronously, or null for nothing: commands, typed messages and presses of the bot's buttons.
 * `sender` is the private chat of the person who acted: the chat itself in a direct message, the
 * presser's own direct message in a space (Google spec 6.3), or the space when someone without one
 * typed a command.
 */
export type LinkedHandler = (
  event: ChatEvent,
  chat: ChannelLink,
  command: Command | null,
  sender: ChannelLink,
) => Promise<ChatMessage | null>;

/** A chat that was offered a link and waits for its person to accept it. */
interface Offered {
  language: Language;
  expiresAt: number;
}

/**
 * The Google Chat bot's linking (Google spec 7.4, 8.1). Someone the farm does not know gets "I don't
 * know who you are on the farm yet." with a **Connect to the farm** button that opens a link offer on
 * the farm's public address; once they accept, the chat is told which printers' notifications will
 * come. A space the bot is added to gets "Connect this space to the farm." with **Connect**: an offer
 * to link it as a group, named as the space is, which makes whoever accepts it its linker. `/link
 * CODE` links as in Telegram, in a direct message or a space, and `/unlink` removes the link.
 *
 * A press in a linked space acts for the person who pressed, found by their own direct message
 * (Google spec 6.3); someone without one gets, visible only to them, how to connect it.
 */
export class GoogleChatBot {
  readonly #deps: GoogleChatBotDeps;
  readonly #offered = new Map<string, Offered>();
  #linked: LinkedHandler;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #watching: Promise<void> = Promise.resolve();
  #stopped = false;

  constructor(deps: GoogleChatBotDeps, linked?: LinkedHandler) {
    this.#deps = deps;
    this.#linked = linked ?? (async (_event, chat) => ({ text: connectText(chat.language).help }));
  }

  /** Replaces what a linked chat gets for anything but `/link` and `/unlink`. */
  onLinked(handler: LinkedHandler): void {
    this.#linked = handler;
  }

  /** Answers an event Google sent, or null for no answer. */
  async handle(event: ChatEvent): Promise<ChatMessage | null> {
    if (event.space === undefined || event.user === undefined) return null;
    if (!HANDLED.has(event.type)) return null;
    const direct = isDirectMessage(event.space);
    const address = event.space.name;
    const fallback = languageOf(event.common?.userLocale);
    const command =
      event.type === 'MESSAGE'
        ? commandOf(event.message)
        : event.type === 'APP_COMMAND'
          ? appCommandOf(event.appCommandMetadata)
          : null;
    let chat: ChannelLink | null;
    try {
      chat = await this.#deps.links.get(address);
    } catch (error) {
      this.#deps.onError(error);
      return { text: text(fallback).apiDown };
    }
    if (command?.name === 'link' && command.args !== '') {
      return this.#redeem(event, command.args, fallback);
    }
    if (command?.name === 'unlink' && chat !== null) return this.#unlink(chat);
    // A button of a chat that is no longer linked does nothing.
    if (chat === null && event.type === 'CARD_CLICKED') return null;
    if (chat === null)
      return direct ? this.#offer(event, fallback) : this.#offerSpace(event, fallback);
    // Linked by an offer whose "Done" has not gone out yet: this answer says it.
    if (event.type !== 'CARD_CLICKED' && this.#offered.delete(address)) {
      return { text: await this.#doneText(chat) };
    }
    if (direct) return this.#linked(event, chat, command, chat);
    const sender = await this.#deps.links.byActor(event.user.name);
    if (sender === null && event.type === 'CARD_CLICKED') return this.#connectPresser(event);
    return this.#linked(event, chat, command, sender ?? chat);
  }

  /** Stops looking for accepted offers. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#watching;
  }

  async #redeem(event: ChatEvent, code: string, fallback: Language): Promise<ChatMessage> {
    const address = event.space?.name ?? '';
    const locale = event.common?.userLocale;
    const title = titleOf(event);
    const { data, response } = await this.#deps.client.POST('/api/channel-links/redeem', {
      body: {
        channel: CHANNEL,
        address,
        code,
        chatKind: isDirectMessage(event.space) ? 'private' : 'group',
        actor: event.user?.name ?? '',
        ...(locale === undefined ? {} : { locale }),
        ...(title === null ? {} : { title }),
      },
    });
    this.#deps.links.invalidate();
    if (data === undefined) {
      return { text: response.status === 400 ? text(fallback).badCode : text(fallback).apiDown };
    }
    this.#offered.delete(address);
    const chat = await this.#deps.links.get(address);
    return { text: chat === null ? connectText(fallback).linked([]) : await this.#doneText(chat) };
  }

  async #unlink(chat: ChannelLink): Promise<ChatMessage> {
    const { response } = await this.#deps.client.DELETE('/api/channel-links/{channel}/{address}', {
      params: { path: { channel: CHANNEL, address: chat.address } },
    });
    this.#deps.links.invalidate();
    return { text: response.ok ? text(chat.language).unlinked : text(chat.language).apiDown };
  }

  /** The card with the button to connect, from a new link offer for the chat. */
  async #offer(event: ChatEvent, language: Language): Promise<ChatMessage> {
    const texts = connectText(language);
    const publicUrl = await this.#deps.address.publicUrl();
    if (publicUrl === null) return { text: `${texts.unknownPerson} ${texts.noButton}` };
    const address = event.space?.name ?? '';
    const { data } = await this.#deps.client.POST('/api/channel-links/offers', {
      body: { channel: CHANNEL, address, chatKind: 'private', actor: event.user?.name ?? '' },
    });
    if (data === undefined) return { text: text(language).apiDown };
    this.#offered.set(address, { language, expiresAt: Date.parse(data.expiresAt) });
    this.#watch();
    return {
      text: texts.unknownPerson,
      cardsV2: connectCard(texts.connectButton, `${publicUrl}/connect/${data.token}`, texts.orCode),
    };
  }

  /** The card that offers to link a space the bot was added to, or a message in it. */
  async #offerSpace(event: ChatEvent, language: Language): Promise<ChatMessage> {
    const texts = connectText(language);
    const publicUrl = await this.#deps.address.publicUrl();
    if (publicUrl === null) return { text: `${texts.connectSpace} ${texts.noButton}` };
    const address = event.space?.name ?? '';
    const title = titleOf(event);
    const { data } = await this.#deps.client.POST('/api/channel-links/offers', {
      body: {
        channel: CHANNEL,
        address,
        chatKind: 'group',
        actor: event.user?.name ?? '',
        ...(title === null ? {} : { title }),
      },
    });
    if (data === undefined) return { text: text(language).apiDown };
    this.#offered.set(address, { language, expiresAt: Date.parse(data.expiresAt) });
    this.#watch();
    return {
      text: texts.connectSpace,
      cardsV2: connectCard(
        texts.connectSpaceButton,
        `${publicUrl}/connect/${data.token}`,
        texts.orCode,
      ),
    };
  }

  /**
   * Someone pressed a button in a space without a linked direct message: tells them, visible only
   * to them and in the thread of the pressed message, how to connect (Google spec 8.3). With a
   * direct message the app can find, **Connect** opens a link offer for it; the app cannot open
   * one (Google spec 1.7), so without it they are asked to write to the app first.
   */
  async #connectPresser(event: ChatEvent): Promise<ChatMessage | null> {
    const language = languageOf(event.common?.userLocale);
    const texts = connectText(language);
    const user = event.user?.name ?? '';
    const space = event.space?.name ?? '';
    let note: ChatMessage = { text: texts.connectPresserNoChat };
    const [direct, publicUrl] = await Promise.all([
      this.#deps.chat.findDirectMessage(user),
      this.#deps.address.publicUrl(),
    ]);
    if (direct !== null && publicUrl !== null) {
      const { data } = await this.#deps.client.POST('/api/channel-links/offers', {
        body: { channel: CHANNEL, address: direct, chatKind: 'private', actor: user },
      });
      if (data !== undefined) {
        this.#offered.set(direct, { language, expiresAt: Date.parse(data.expiresAt) });
        this.#watch();
        note = {
          text: texts.connectPresser,
          cardsV2: connectCard(texts.connectSpaceButton, `${publicUrl}/connect/${data.token}`),
        };
      }
    }
    const thread = event.message?.thread?.name;
    await this.#deps.chat.create(
      space,
      {
        ...note,
        privateMessageViewer: { name: user },
        ...(thread === undefined ? {} : { thread: { name: thread } }),
      },
      { reply: thread !== undefined },
    );
    // A button that asked for a dialog gets the note in place of it.
    return event.isDialogEvent === true ? closeDialog(note.text ?? '') : null;
  }

  /** "Done", with the printers whose notifications the chat's person may see. */
  async #doneText(chat: ChannelLink): Promise<string> {
    const texts = connectText(chat.language);
    if (!chat.permissions.includes('printers.view')) return texts.linked([]);
    const { data } = await this.#deps.client.GET('/api/printers');
    const names = (data ?? []).map((printer) => printer.name).sort((a, b) => a.localeCompare(b));
    return texts.linked(names);
  }

  /**
   * Looks up the chats offered a link every `offerPollMs` while any waits. The core says nothing
   * when an offer is accepted, so the link list tells: a chat that is linked now gets "Done", and
   * an offer that expired is forgotten.
   */
  #watch(): void {
    if (this.#timer !== null || this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#watching = this.#check()
        .catch((error: unknown) => this.#deps.onError(error))
        .finally(() => {
          this.#timer = null;
          if (this.#offered.size > 0) this.#watch();
        });
    }, this.#deps.offerPollMs ?? OFFER_POLL_MS);
  }

  async #check(): Promise<void> {
    this.#deps.links.invalidate();
    const now = this.#deps.clock.now().getTime();
    for (const [address, offered] of [...this.#offered]) {
      const chat = await this.#deps.links.get(address);
      if (chat === null) {
        if (offered.expiresAt <= now) this.#offered.delete(address);
        continue;
      }
      if (!this.#offered.delete(address)) continue;
      await this.#deps.chat.create(address, { text: await this.#doneText(chat) });
    }
  }
}

/** The space's name as Chat gives it, for the link; null for a direct message or a nameless chat. */
function titleOf(event: ChatEvent): string | null {
  if (isDirectMessage(event.space)) return null;
  const name = event.space?.displayName?.trim() ?? '';
  return name === '' ? null : name.slice(0, 200);
}

/** A card with one button that opens `url`, and a line of text under it. */
function connectCard(button: string, url: string, below?: string): CardWithId[] {
  return [
    {
      cardId: 'connect',
      card: {
        sections: [
          {
            widgets: [
              { buttonList: { buttons: [{ text: button, onClick: { openLink: { url } } }] } },
              ...(below === undefined ? [] : [{ textParagraph: { text: below } }]),
            ],
          },
        ],
      },
    },
  ];
}
