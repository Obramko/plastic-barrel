import { CLOSING_KINDS, type Clock, type NotificationKind } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { ChannelLink } from './links.ts';
import type { ChannelRecord, MessageRef, RecordedMessage } from './record.ts';

/** A message with nothing left to close is deleted this long after it was sent. */
const KEEP_MS = 24 * 3_600_000;
/** How often the record is looked through, by default. */
const EVERY_MS = 10 * 60_000;
/** The states of a visit message whose visit is still current; its message is edited as it goes on. */
const CURRENT_VISITS: ReadonlySet<string> = new Set([
  'planned',
  'time_to_go',
  'on_the_way',
  'postponed',
]);
const CLOSING: ReadonlySet<string> = new Set<NotificationKind>(CLOSING_KINDS);

/** A notification as the sweep needs it: whether it is still open, and of a kind that closes. */
export interface SweepNotification {
  id: string;
  kind: string;
  closedAt?: string | null;
}

export interface SweepOptions<Ref extends MessageRef = number> {
  /** The record of sent messages: the messages of the last 48 hours still in their chats. */
  record: Pick<ChannelRecord, 'editable' | 'removed'>;
  /** The linked chats, with each one's effective `closedMessages`. */
  links: { get: (address: string) => Promise<ChannelLink | null> };
  /** The farm's latest notifications, read only when a message to look at carries some. */
  notifications: () => Promise<SweepNotification[]>;
  /** Deletes a message the bot sent; throws the channel's error on failure. */
  remove: (address: string, messageId: Ref) => Promise<unknown>;
  /** How a message ref the record kept reads back as the channel's own; `Number` by default. */
  refOf?: (recorded: string) => Ref;
  /** Whether a refused delete says the message is gone or can no longer be deleted. */
  gone?: (error: unknown) => boolean;
  /** Whether a recorded message is the head of a day thread: the newest of each chat stays. */
  isHead?: (message: RecordedMessage) => boolean;
  clock: Clock;
  /** How often to look, in ms; 10 minutes by default. */
  everyMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Deletes, in chats whose `closedMessages` is `remove`, the messages that carry nothing for a person
 * once they are a day old (sent message rules, 12.4af): "back online", free printers, a trace of a
 * button, a visit that is over, an answer to a command, and messages whose notifications all closed
 * while nobody edited them, such as during a restart. A message stays while a notification in it is
 * open and of a kind that closes, or is not among the latest the farm lists; a visit message stays
 * while its visit is current, and the newest day head of a chat stays. The notifier deletes the
 * messages that close while it runs; this catches the rest. Telegram lets a bot delete a message for
 * 48 hours, which the record's list already keeps to.
 */
export class Sweep<Ref extends MessageRef = number> {
  readonly #options: SweepOptions<Ref>;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: SweepOptions<Ref>) {
    this.#options = options;
  }

  /** Looks now, and then every `everyMs`. */
  start(): void {
    void this.#run();
    this.#timer = setInterval(() => void this.#run(), this.#options.everyMs ?? EVERY_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  #run(): Promise<void> {
    if (this.#running !== null) return this.#running;
    this.#running = this.sweep()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  /** Looks through the record once and deletes what may go. */
  async sweep(): Promise<void> {
    const now = this.#options.clock.now().getTime();
    const messages = await this.#options.record.editable();
    const heads = this.#newestHeads(messages);
    const due: RecordedMessage[] = [];
    for (const message of messages) {
      if (message.removedAt !== null) continue;
      if (now - Date.parse(message.sentAt) < KEEP_MS) continue;
      if (message.state !== null && CURRENT_VISITS.has(message.state)) continue;
      if (heads.has(message)) continue;
      const link = await this.#options.links.get(message.address);
      if (link?.closedMessages !== 'remove') continue;
      due.push(message);
    }
    let open: Map<string, SweepNotification> | null = null;
    for (const message of due) {
      if (message.notificationIds.length > 0) {
        open ??= new Map((await this.#options.notifications()).map((n) => [n.id, n]));
        if (message.notificationIds.some((id) => waits(open?.get(id)))) continue;
      }
      await this.#remove(message);
    }
  }

  async #remove(message: RecordedMessage): Promise<void> {
    const ref = this.#options.refOf?.(message.ref) ?? (Number(message.ref) as Ref);
    try {
      await this.#options.remove(message.address, ref);
    } catch (error) {
      if (this.#options.gone?.(error) !== true) {
        this.#options.onError?.(error);
        return;
      }
    }
    this.#options.record.removed(message.address, message.ref);
  }

  /** The newest day head of each chat, which stays whatever its age. */
  #newestHeads(messages: RecordedMessage[]): Set<RecordedMessage> {
    const newest = new Map<string, RecordedMessage>();
    if (this.#options.isHead === undefined) return new Set();
    for (const message of messages) {
      if (!this.#options.isHead(message)) continue;
      const known = newest.get(message.address);
      if (known === undefined || Date.parse(known.sentAt) < Date.parse(message.sentAt)) {
        newest.set(message.address, message);
      }
    }
    return new Set(newest.values());
  }
}

/** The farm's latest 500 notifications, open and closed, as `SweepOptions.notifications` reads them. */
export function latestNotificationsOf(
  client: ReturnType<typeof createPlasticBarrelClient>,
): () => Promise<SweepNotification[]> {
  return async () => {
    const { data } = await client.GET('/api/notifications', { params: { query: { limit: 500 } } });
    if (data === undefined) throw new Error('Could not load the latest notifications');
    return data;
  };
}

/** Whether a notification still waits for a person; one the farm no longer lists might. */
function waits(notification: SweepNotification | undefined): boolean {
  if (notification === undefined) return true;
  return notification.closedAt == null && CLOSING.has(notification.kind);
}
