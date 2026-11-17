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
import type { ChatApi } from './chat-api.ts';
import { type ChatEvent, type ChatMessage, isDirectMessage } from './chat-types.ts';
import { appCommandOf, type Command, commandOf } from './commands.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The channel's name in the core's channel routes. */
export const CHANNEL = 'google-chat';
/** The events a direct message answers; the rest are left alone. */
const HANDLED = new Set(['MESSAGE', 'ADDED_TO_SPACE', 'CARD_CLICKED', 'APP_COMMAND']);
/** How often the chats waiting for someone to accept a link offer are looked up. */
const OFFER_POLL_MS = 5_000;

export interface GoogleChatBotDeps {
  client: Client;
  /** The linked Google Chat spaces (`new LinkCache(client, ttl, 'google-chat')`). */
  links: LinkCache;
  /** Sends what the bot says outside an answer to an event, such as "Done" after a link offer. */
  chat: Pick<ChatApi, 'create'>;
  /** The farm's public address, which the button to connect opens a page of. */
  address: { publicUrl(): Promise<string | null> };
  clock: Clock;
  /** How often to look for accepted link offers, in ms; five seconds by default. */
  offerPollMs?: number;
  onError: (error: unknown) => void;
}

/**
 * What the bot does in a linked direct message besides `/link` and `/unlink`. It answers the event
 * synchronously, or null for nothing: commands, typed messages and presses of the bot's buttons.
 */
export type LinkedHandler = (
  event: ChatEvent,
  chat: ChannelLink,
  command: Command | null,
) => Promise<ChatMessage | null>;

/** A chat that was offered a link and waits for its person to accept it. */
interface Offered {
  language: Language;
  expiresAt: number;
}

/**
 * The Google Chat bot in direct messages (Google spec 7.4). Someone the farm does not know gets
 * "I don't know who you are on the farm yet." with a **Connect to the farm** button that opens a
 * link offer on the farm's public address; once they accept, the chat is told which printers'
 * notifications will come. `/link CODE` links as in Telegram and `/unlink` removes the link. A space
 * that is not a direct message is left alone for now (Google spec 8).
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
    if (!isDirectMessage(event.space) || event.space === undefined || event.user === undefined) {
      return null;
    }
    if (!HANDLED.has(event.type)) return null;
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
    if (chat === null) return this.#offer(event, fallback);
    // Linked by an offer whose "Done" has not gone out yet: this answer says it.
    if (event.type !== 'CARD_CLICKED' && this.#offered.delete(address)) {
      return { text: await this.#doneText(chat) };
    }
    return this.#linked(event, chat, command);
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
    const { data, response } = await this.#deps.client.POST('/api/channel-links/redeem', {
      body: {
        channel: CHANNEL,
        address,
        code,
        chatKind: 'private',
        actor: event.user?.name ?? '',
        ...(locale === undefined ? {} : { locale }),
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
      cardsV2: [
        {
          cardId: 'connect',
          card: {
            sections: [
              {
                widgets: [
                  {
                    buttonList: {
                      buttons: [
                        {
                          text: texts.connectButton,
                          onClick: { openLink: { url: `${publicUrl}/connect/${data.token}` } },
                        },
                      ],
                    },
                  },
                  { textParagraph: { text: texts.orCode } },
                ],
              },
            ],
          },
        },
      ],
    };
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
