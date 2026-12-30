import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { VISIT_DATA, visitAnswerOf } from './visit-messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * A message as its channel knows it: Telegram numbers its messages, Google Chat names them
 * (`spaces/…/messages/…`). The record keeps it as text.
 */
export type MessageRef = number | string;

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
  /** The channel the messages are in, such as `telegram`. */
  channel: string;
  /**
   * Whether a message went out without a sound because of quiet hours (spec 4.8.3a); such a message
   * is recorded as not rung unless the sender said otherwise.
   */
  silenced?: (address: string, messageId: MessageRef) => boolean;
  onError?: (error: unknown) => void;
}

/**
 * Reports to the record of section 10 (notifications plan R2) what the extension sends, edits and
 * deletes, and what people press. Writes go out in the background, in order per message; a write
 * that fails goes to `onError` and never stops a message. A message is known by its chat and its
 * message ref in the channel; `editable` reads back what was sent before a restart, so its edits are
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
  sent(address: string, messageId: MessageRef, about: About): void {
    const silenced = this.#options.silenced?.(address, messageId) ?? false;
    const { rang = !silenced, ...rest } = about;
    const id = this.#track(
      (async () => {
        const { data } = await this.#options.client.POST('/api/channel-links/{channel}/messages', {
          params: { path: { channel: this.#options.channel } },
          body: { ...rest, address, ref: String(messageId), rang },
        });
        if (data === undefined) throw new Error(`The record refused the message in ${address}`);
        return data.message.id;
      })(),
    );
    this.#ids.set(key(address, messageId), id);
  }

  /** A message was edited, with what else changed. A message the record does not know is left. */
  edited(address: string, messageId: MessageRef, change: Change = {}): void {
    this.#patch(address, messageId, { edited: true, ...change });
  }

  /** A message was deleted from its chat. */
  removed(address: string, messageId: MessageRef): void {
    this.#patch(address, messageId, { removed: true });
  }

  /**
   * A person pressed a button in the chat at `address`; `actor` is their own id in the channel,
   * which they are known by, and `messageId` the message the button was under.
   */
  pressed(press: {
    address: string;
    actor: string;
    messageId: MessageRef | null;
    action: string;
  }): void {
    this.#track(
      (async () => {
        const { error } = await this.#options.client.POST('/api/channel-links/{channel}/presses', {
          params: { path: { channel: this.#options.channel } },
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
        params: { path: { channel: this.#options.channel } },
      });
      if (data === undefined) throw new Error('Could not read the messages sent before');
      for (const message of data.messages) {
        const known = key(message.address, message.ref);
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
    messageId: MessageRef,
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
          { params: { path: { channel: this.#options.channel, id } }, body },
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

function key(address: string, messageId: MessageRef): string {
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
    ex: 'explain',
    ask: 'ask_stop',
    do: 'proposal',
  };
  const visit = VISIT_DATA.exec(data);
  if (visit !== null) return visitAnswerOf(visit[1] ?? '') ?? 'unknown';
  const parts = data.split(':');
  if (parts[0] === 'pb') return clear[parts[1] ?? ''] ?? 'unknown';
  if (parts[0] === 'pp') return 'presence_option';
  // "I'm going" and "Not going" carry the location after a colon.
  return (parts[0] ?? '').slice(0, 64) || 'unknown';
}
