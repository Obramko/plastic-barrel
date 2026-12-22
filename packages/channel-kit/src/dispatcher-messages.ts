import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { ButtonRow } from './controls.ts';
import { endTime, type Language } from './messages.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** What the core says a dispatcher's chat should show about a group of free printers. */
export type DispatcherMessageItem =
  paths['/api/channel-links/dispatcher-messages']['get']['responses'][200]['content']['application/json'][number];

type Reason = DispatcherMessageItem['printers'][number]['reason'];
type Why = Extract<NonNullable<Reason>, { kind: 'nothing' }>['why'];

const TEXTS = {
  en: {
    free: (list: string) => `Free and waiting for a print: ${list}`,
    allStarted: (list: string) => `All started: ${list}`,
    noneWaits: (list: string) => `No printer waits any more: ${list}`,
    clearedBy: (by: string, at: string) => `Cleared by ${by} at ${at}`,
    clearedAt: (at: string) => `Cleared at ${at}`,
    off: 'Auto starts are off.',
    manual: 'in Manual',
    why: {
      no_queues: 'it looks in no queue',
      empty: 'its queues hold nothing to print',
      no_fit: 'nothing in its queues fits it',
      conditions: 'nothing in its queues passes their conditions now',
      colour: 'nothing in its queues takes its spool',
      taken: 'printers decided before it took what its queues still needed',
      paused: 'what its queues hold for it is paused',
    } satisfies Record<Why, string>,
    colour: (spool: string) => `nothing in its queues takes its ${spool}`,
    spool: (material: string, colour: string | null) =>
      colour === null ? material : `${colour} ${material}`,
    empty: (tools: string, count: number) => `${tools} ${count === 1 ? 'is' : 'are'} empty`,
    started: (list: string) => `Started since: ${list}`,
  },
  uk: {
    free: (list: string) => `Вільні й чекають на друк: ${list}`,
    allStarted: (list: string) => `Усі почали друк: ${list}`,
    noneWaits: (list: string) => `Жоден принтер уже не чекає: ${list}`,
    clearedBy: (by: string, at: string) => `Знято о ${at} (${by})`,
    clearedAt: (at: string) => `Знято о ${at}`,
    off: 'Автозапуск вимкнено.',
    manual: 'режим «Вручну»',
    why: {
      no_queues: 'він не дивиться в жодну чергу',
      empty: 'у його чергах немає що друкувати',
      no_fit: 'у його чергах ніщо йому не підходить',
      conditions: 'жодна плита в його чергах зараз не проходить умов',
      colour: 'у його чергах немає нічого під його котушку',
      taken: 'принтери, вирішені раніше, забрали те, що лишалося в його чергах',
      paused: 'те, що в його чергах для нього є, на паузі',
    } satisfies Record<Why, string>,
    colour: (spool: string) => `у його чергах немає нічого під ${spool}`,
    spool: (material: string, colour: string | null) =>
      colour === null ? material : `${material}, ${colour}`,
    empty: (tools: string, count: number) => `${tools} ${count === 1 ? 'порожній' : 'порожні'}`,
    started: (list: string) => `Почали друк відтоді: ${list}`,
  },
} as const;

function reasonText(language: Language, reason: NonNullable<Reason>): string {
  const texts = TEXTS[language];
  if (reason.kind === 'manual') return texts.manual;
  const { emptyTools = [] } = reason;
  if (reason.why === 'colour' && emptyTools.length > 0) {
    return texts.empty(emptyTools.map((tool) => `T${tool}`).join(', '), emptyTools.length);
  }
  if (reason.why === 'colour' && reason.spool !== null) {
    return texts.colour(texts.spool(reason.spool.material, reason.spool.colour));
  }
  return texts.why[reason.why];
}

/**
 * The text of a message about free printers (notifications design 8): the free printers and who
 * cleared them when, why each waits as far as the scheduler says, and the printers that started
 * since. A group that is done says that every printer started, or that none waits any more.
 */
export function dispatcherMessageText(item: DispatcherMessageItem): string {
  const language = item.language;
  const texts = TEXTS[language];
  const at = endTime(language, item.timeZone, item.clearedAt, item.clearedAt);
  const by =
    item.clearedBy.length === 0
      ? texts.clearedAt(at)
      : texts.clearedBy(item.clearedBy.join(', '), at);
  const names = (printers: DispatcherMessageItem['printers']) =>
    printers.map((printer) => printer.name).join(', ');
  const started = item.printers.filter((printer) => printer.state === 'started');
  const prefix = item.severalLocations ? `${item.location.name}. ` : '';
  if (item.done) {
    const all = started.length === item.printers.length;
    const head = all
      ? texts.allStarted(names(item.printers))
      : texts.noneWaits(names(item.printers));
    const lines = [`${prefix}${head}. ${by}`];
    if (!all && started.length > 0) lines.push(texts.started(names(started)));
    return lines.join('\n');
  }
  const free = item.printers.filter((printer) => printer.state === 'free');
  const lines = [`${prefix}${texts.free(names(free))}. ${by}`];
  if (item.schedulerOff) lines.push(texts.off);
  for (const printer of free) {
    if (printer.reason !== null)
      lines.push(`${printer.name}: ${reasonText(language, printer.reason)}`);
  }
  if (started.length > 0) lines.push(texts.started(names(started)));
  return lines.join('\n');
}

export interface DispatcherMessagesOptions<Ref extends MessageRef = number> {
  client: Client;
  channel: string;
  /** Sends a message; `ring` false sends it without a sound. */
  send: (address: string, text: string, rows: ButtonRow[], ring: boolean) => Promise<Ref>;
  edit: (address: string, ref: Ref, text: string, rows: ButtonRow[]) => Promise<unknown>;
  /** Whether an edit failed because the message is gone or too old to edit. */
  cannotEdit?: (error: unknown) => boolean;
  record?: Pick<ChannelRecord, 'sent' | 'edited' | 'editable'>;
  /** The channel's message ref from the text the record keeps; a number by default. */
  refOf?: (ref: string) => Ref;
  pollMs?: number;
  onError?: (error: unknown) => void;
}

interface Held<Ref extends MessageRef> {
  ref: Ref;
  shown: string;
}

interface Restored<Ref extends MessageRef> {
  address: string;
  ref: Ref;
  printerIds: string[];
  sentAt: string;
}

/**
 * One silent message per dispatcher's chat and group of free printers (notifications design 8,
 * plan 4.2). A group is sent once it has a free printer, edited as its printers start, and edited
 * once more when it is done; then it is forgotten and never sent again. After a restart it edits
 * the messages the record kept, matched by chat and printers.
 */
export class DispatcherMessages<Ref extends MessageRef = number> {
  readonly #options: DispatcherMessagesOptions<Ref>;
  readonly #held = new Map<string, Held<Ref>>();
  readonly #finished = new Set<string>();
  #restored: Restored<Ref>[] = [];
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: DispatcherMessagesOptions<Ref>) {
    this.#options = options;
  }

  async start(): Promise<void> {
    await this.restore();
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Polls the feed now, unless a poll runs. */
  refresh(): Promise<void> {
    if (this.#running !== null) return this.#running;
    this.#running = this.poll()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  /**
   * Takes back the messages about free printers the record kept, to edit them after a restart.
   * Notifications for the dispatcher (a printer offline, a light left on) share the shelf; they
   * carry their notifications and stay the notifier's.
   */
  async restore(): Promise<void> {
    const recorded = (await this.#options.record?.editable()) ?? [];
    this.#restored = recorded
      .filter(
        (message) =>
          message.shelf === 'dispatcher' &&
          message.notificationIds.length === 0 &&
          message.removedAt == null,
      )
      .map((message) => ({
        address: message.address,
        ref: this.#options.refOf?.(message.ref) ?? (Number(message.ref) as Ref),
        printerIds: message.printerIds,
        sentAt: message.sentAt,
      }));
  }

  async poll(): Promise<void> {
    const { data, error } = await this.#options.client.GET(
      '/api/channel-links/dispatcher-messages',
      {
        params: { query: { channel: this.#options.channel } },
      },
    );
    if (data === undefined) throw error ?? new Error('Could not read the dispatcher messages');
    const seen = new Set<string>();
    for (const item of data) {
      const key = `${item.address}|${item.key}`;
      seen.add(key);
      try {
        await this.#follow(key, item, data);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
    // A group the feed no longer lists is too old to tell: it is left as it is.
    for (const key of [...this.#held.keys()]) if (!seen.has(key)) this.#held.delete(key);
  }

  async #follow(
    key: string,
    item: DispatcherMessageItem,
    feed: readonly DispatcherMessageItem[],
  ): Promise<void> {
    // A group told to its end takes no message back: one more each poll would be rewritten.
    if (this.#finished.has(key)) return;
    let held = this.#held.get(key) ?? this.#adopt(key, item, feed);
    if (held === undefined) {
      if (item.done) return;
      if (!item.printers.some((printer) => printer.state === 'free')) return;
      const text = dispatcherMessageText(item);
      const ref = await this.#options.send(item.address, text, [], false);
      this.#options.record?.sent(item.address, ref, this.#about(item));
      held = { ref, shown: text };
      this.#held.set(key, held);
      return;
    }
    await this.#edit(held, item);
    if (item.done) {
      this.#held.delete(key);
      this.#finished.add(key);
    }
  }

  /**
   * A message sent before a restart to the same chat about the same printers, since the clear, and
   * not since a later clear of any of them: that message belongs to the later group.
   */
  #adopt(
    key: string,
    item: DispatcherMessageItem,
    feed: readonly DispatcherMessageItem[],
  ): Held<Ref> | undefined {
    const ids = new Set(item.printers.map((printer) => printer.id));
    const later = feed.filter(
      (other) => other.address === item.address && other.clearedAt > item.clearedAt,
    );
    const index = this.#restored.findIndex(
      (message) =>
        message.address === item.address &&
        message.sentAt >= item.clearedAt &&
        message.printerIds.some((id) => ids.has(id)) &&
        !later.some(
          (other) =>
            other.clearedAt <= message.sentAt &&
            other.printers.some((printer) => message.printerIds.includes(printer.id)),
        ),
    );
    if (index < 0) return undefined;
    const [message] = this.#restored.splice(index, 1);
    if (message === undefined) return undefined;
    const held = { ref: message.ref, shown: '' };
    this.#held.set(key, held);
    return held;
  }

  async #edit(held: Held<Ref>, item: DispatcherMessageItem): Promise<void> {
    const text = dispatcherMessageText(item);
    if (text === held.shown) return;
    try {
      await this.#options.edit(item.address, held.ref, text, []);
      this.#options.record?.edited(item.address, held.ref, {
        printerIds: item.printers.map((printer) => printer.id),
      });
    } catch (error) {
      if (this.#options.cannotEdit?.(error) !== true) throw error;
    }
    held.shown = text;
  }

  #about(item: DispatcherMessageItem) {
    return {
      shelf: 'dispatcher' as const,
      locationId: item.location.id,
      printerIds: item.printers.map((printer) => printer.id),
      notificationIds: [],
      rang: false,
    };
  }
}
