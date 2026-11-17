import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { Context, MiddlewareFn, Transformer } from 'grammy';

type Client = ReturnType<typeof createPlasticBarrelClient>;

const CHANNEL = 'telegram';

/** A message as the record keeps it (`GET /api/channel-links/{channel}/messages`). */
export type RecordedMessage =
  paths['/api/channel-links/{channel}/messages']['get']['responses'][200]['content']['application/json']['messages'][number];

type MessageBody =
  paths['/api/channel-links/{channel}/messages']['post']['requestBody']['content']['application/json'];

/** What a sent message is about: its shelf, the state of a visit message, printers, notifications. */
export type About = Omit<MessageBody, 'address' | 'ref' | 'rang'> & { rang?: boolean };

/** What an edit changed besides the text. */
export type Change = Pick<About, 'state' | 'printerIds' | 'notificationIds'>;

export interface ChannelRecordOptions {
  client: Client;
  /**
   * Whether a message went out without a sound because of quiet hours (spec 4.8.3a); such a message
   * is recorded as not rung unless the sender said otherwise.
   */
  silenced?: (address: string, messageId: number) => boolean;
  onError?: (error: unknown) => void;
}

/**
 * Reports to the record of section 10 (notifications plan R2) what the extension sends, edits and
 * deletes, and what people press. Writes go out in the background, in order per message; a write
 * that fails goes to `onError` and never stops a message. A message is known by its chat and its
 * Telegram message id; `editable` reads back what was sent before a restart, so its edits are
 * recorded too.
 */
export class ChannelRecord {
  readonly #options: ChannelRecordOptions;
  /** The record id of each message, by `address/messageId`; null when the record refused it. */
  readonly #ids = new Map<string, Promise<string | null>>();
  readonly #writing = new Set<Promise<unknown>>();

  constructor(options: ChannelRecordOptions) {
    this.#options = options;
  }

  /**
   * A message went out to the chat. It rang unless `about.rang` says otherwise or quiet hours
   * silenced it.
   */
  sent(address: string, messageId: number, about: About): void {
    const silenced = this.#options.silenced?.(address, messageId) ?? false;
    const { rang = !silenced, ...rest } = about;
    const id = this.#track(
      (async () => {
        const { data } = await this.#options.client.POST('/api/channel-links/{channel}/messages', {
          params: { path: { channel: CHANNEL } },
          body: { ...rest, address, ref: String(messageId), rang },
        });
        if (data === undefined) throw new Error(`The record refused the message in ${address}`);
        return data.message.id;
      })(),
    );
    this.#ids.set(key(address, messageId), id);
  }

  /** A message was edited, with what else changed. A message the record does not know is left. */
  edited(address: string, messageId: number, change: Change = {}): void {
    this.#patch(address, messageId, { edited: true, ...change });
  }

  /** A message was deleted from its chat. */
  removed(address: string, messageId: number): void {
    this.#patch(address, messageId, { removed: true });
  }

  /**
   * A person pressed a button in the chat at `address`; `actor` is their Telegram user id, which
   * they are known by, and `messageId` the message the button was under.
   */
  pressed(press: {
    address: string;
    actor: string;
    messageId: number | null;
    action: string;
  }): void {
    this.#track(
      (async () => {
        const { error } = await this.#options.client.POST('/api/channel-links/{channel}/presses', {
          params: { path: { channel: CHANNEL } },
          body: {
            address: press.address,
            actor: press.actor,
            ref: press.messageId === null ? null : String(press.messageId),
            action: press.action,
          },
        });
        if (error !== undefined) throw new Error(`The record refused a press in ${press.address}`);
      })(),
    );
  }

  /**
   * The messages sent in the last 48 hours that are still in their chats, oldest first; they are
   * remembered, so their edits are recorded. Empty when the record cannot be read.
   */
  async editable(): Promise<RecordedMessage[]> {
    try {
      const { data } = await this.#options.client.GET('/api/channel-links/{channel}/messages', {
        params: { path: { channel: CHANNEL } },
      });
      if (data === undefined) throw new Error('Could not read the messages sent before');
      for (const message of data.messages) {
        const known = key(message.address, Number(message.ref));
        if (!this.#ids.has(known)) this.#ids.set(known, Promise.resolve(message.id));
      }
      return data.messages;
    } catch (error) {
      this.#options.onError?.(error);
      return [];
    }
  }

  /** Resolves when every write so far is done. */
  async whenIdle(): Promise<void> {
    while (this.#writing.size > 0) await Promise.all(this.#writing);
  }

  #patch(
    address: string,
    messageId: number,
    body: paths['/api/channel-links/{channel}/messages/{id}']['patch']['requestBody']['content']['application/json'],
  ): void {
    const known = this.#ids.get(key(address, messageId));
    if (known === undefined) return;
    this.#track(
      (async () => {
        const id = await known.catch(() => null);
        if (id === null) return;
        const { response } = await this.#options.client.PATCH(
          '/api/channel-links/{channel}/messages/{id}',
          { params: { path: { channel: CHANNEL, id } }, body },
        );
        if (!response.ok) throw new Error(`The record refused an edit in ${address}`);
      })(),
    );
  }

  /** Keeps a write in `whenIdle` and reports its failure; the caller may still read its result. */
  #track<T>(write: Promise<T>): Promise<T | null> {
    const kept = write.catch((error: unknown) => {
      this.#options.onError?.(error);
      return null;
    });
    this.#writing.add(kept);
    void kept.finally(() => this.#writing.delete(kept));
    return kept;
  }
}

function key(address: string, messageId: number): string {
  return `${address}/${messageId}`;
}

/** The action a button's callback data stands for, as the record names presses. */
export function pressAction(data: string): string {
  const clear: Record<string, string> = {
    c: 'clear',
    r: 'clear_repeat',
    x: 'rejects',
    all: 'clear_all_rejected',
    some: 'clear_some_rejected',
    sp: 'spool_replaced',
    s: 'rejects_step',
    sd: 'rejects_done',
    sb: 'rejects_back',
    sn: 'rejects_label',
    cs: 'confirm_start',
  };
  const parts = data.split(':');
  if (parts[0] === 'pb') return clear[parts[1] ?? ''] ?? 'unknown';
  if (parts[0] === 'pp') return 'presence_option';
  // "I'm going" and "Not going" carry the location after a colon.
  return (parts[0] ?? '').slice(0, 64) || 'unknown';
}

/**
 * Records every button press, and every message the bot sends, edits or deletes through the
 * update's own context: answers to commands are `reply`, and an edit of a message the record knows
 * is its edit. Messages sent through `bot.api` (the notifier, the reminders) report themselves.
 */
export function recording(record: ChannelRecord): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (query?.data !== undefined && ctx.chat !== undefined) {
      record.pressed({
        address: String(ctx.chat.id),
        actor: String(query.from.id),
        messageId: query.message?.message_id ?? null,
        action: pressAction(query.data),
      });
    }
    ctx.api.config.use(replies(record));
    await next();
  };
}

function replies(record: ChannelRecord): Transformer {
  return async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    if (!result.ok) return result;
    const sent = payload as { chat_id?: number | string; message_id?: number };
    const address = sent.chat_id === undefined ? null : String(sent.chat_id);
    if (address === null) return result;
    if (method === 'sendMessage') {
      const messageId = (result.result as { message_id: number }).message_id;
      const silent = (payload as { disable_notification?: boolean }).disable_notification === true;
      record.sent(address, messageId, { shelf: 'reply', rang: !silent });
    } else if (
      (method === 'editMessageText' || method === 'editMessageReplyMarkup') &&
      sent.message_id !== undefined
    ) {
      record.edited(address, sent.message_id);
    } else if (method === 'deleteMessage' && sent.message_id !== undefined) {
      record.removed(address, sent.message_id);
    }
    return result;
  };
}
