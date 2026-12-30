import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { ButtonRow } from './controls.ts';
import type { LinkCache } from './links.ts';
import { endTime, type Language } from './messages.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The farewell a chat should show (`GET /api/channel-links/farewells`). */
export type FarewellItem =
  paths['/api/channel-links/farewells']['get']['responses'][200]['content']['application/json'][number];

const TEXTS = {
  en: {
    head: 'That’s all for today, thank you.',
    whileNobody: 'While nobody is here:',
    waits: (name: string, until: string) => `${name} waits until ${until}`,
    waitsOn: (name: string) => `${name} waits`,
    endsAndWaits: (name: string, at: string, until: string) =>
      `${name} ends at ${at} and waits until ${until}`,
    ends: (name: string, at: string) => `${name} ends at ${at}`,
    prints: (name: string, until: string) => `${name} prints until ${until}`,
    runsOut: (name: string, at: string | null, until: string | null) =>
      `${name}: the spool runs out ${at === null ? 'any moment' : `around ${at}`}, then it waits${until === null ? '' : ` until ${until}`}`,
    staying: (names: string) => `Still on site: ${names}`,
    next: (name: string, at: string) => `Next: ${name} at ${at}`,
  },
  uk: {
    head: 'На сьогодні все, дякую.',
    whileNobody: 'Поки нікого не буде:',
    waits: (name: string, until: string) => `${name} чекатиме до ${until}`,
    waitsOn: (name: string) => `${name} чекатиме`,
    endsAndWaits: (name: string, at: string, until: string) =>
      `${name} закінчить о ${at} і чекатиме до ${until}`,
    ends: (name: string, at: string) => `${name} закінчить о ${at}`,
    prints: (name: string, until: string) => `${name} друкує до ${until}`,
    runsOut: (name: string, at: string | null, until: string | null) =>
      `${name}: котушка закінчиться ${at === null ? 'будь-якої миті' : `близько ${at}`}, далі чекатиме${until === null ? '' : ` до ${until}`}`,
    staying: (names: string) => `Ще на місці: ${names}`,
    next: (name: string, at: string) => `Далі: ${name} о ${at}`,
  },
} as const satisfies Record<Language, unknown>;

/** The text of a farewell (notifications design 5.8); `now` tells a printer that already waits. */
export function farewellText(item: FarewellItem, now: Date): string {
  const texts = TEXTS[item.language];
  const time = (at: string) => endTime(item.language, item.timeZone, at, at);
  const prefix = item.severalLocations ? `${item.location.name}. ` : '';
  const lines = [
    ...item.waits.map((wait) => {
      if (wait.runout) {
        return texts.runsOut(
          wait.name,
          wait.anyMoment ? null : time(wait.readyAt),
          wait.until === null ? null : time(wait.until),
        );
      }
      const waiting = new Date(wait.readyAt) <= now;
      if (wait.until === null) {
        return waiting ? texts.waitsOn(wait.name) : texts.ends(wait.name, time(wait.readyAt));
      }
      return waiting
        ? texts.waits(wait.name, time(wait.until))
        : texts.endsAndWaits(wait.name, time(wait.readyAt), time(wait.until));
    }),
    ...item.printing.map((print) => texts.prints(print.name, time(print.endsAt))),
  ];
  const head = lines.length === 0 ? texts.head : `${texts.head} ${texts.whileNobody}`;
  const staying = item.staying.length === 0 ? [] : [texts.staying(item.staying.join(', '))];
  const next = item.next === null ? [] : [texts.next(item.next.name, time(item.next.at))];
  return [`${prefix}${head}`, ...lines, ...staying, ...next].join('\n');
}

/**
 * Who is owed an apology (notifications design 5.8): a chat told goodbye whose person's shift has
 * not ended. The first message that needs them again takes it, once. Kept in memory: after a
 * restart nobody is owed one.
 */
export class Apologies {
  readonly #clock: Clock;
  /** The end of the shift, by chat address. */
  readonly #owed = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** The chat was told goodbye; it is owed an apology until `until`. */
  owe(address: string, until: Date): void {
    this.#owed.set(address, until.getTime());
  }

  /** Whether the chat is owed an apology now; true at most once per farewell. */
  take(address: string): boolean {
    const until = this.#owed.get(address);
    if (until === undefined) return false;
    this.#owed.delete(address);
    return this.#clock.now().getTime() <= until;
  }
}

/** `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat. */
export interface FarewellsOptions<Ref extends MessageRef = number> {
  client: Client;
  /** The channel the chats are in, such as `telegram`. */
  channel: string;
  links: LinkCache;
  /** Sends a new message; `ring` false asks for no sound. */
  send: (address: string, text: string, rows: ButtonRow[], ring: boolean) => Promise<Ref>;
  edit: (address: string, ref: Ref, text: string, rows: ButtonRow[]) => Promise<unknown>;
  /** Whether an edit failed because the message can never be edited again. */
  cannotEdit?: (error: unknown) => boolean;
  /** How a message ref the record kept reads back as the channel's own; `Number` by default. */
  refOf?: (recorded: string) => Ref;
  pollMs?: number;
  record?: ChannelRecord;
  clock: Clock;
  /** Where a farewell sent is noted, so the first message that needs the person says sorry. */
  apologies?: Apologies;
  onError?: (error: unknown) => void;
}

/** A farewell a chat holds, by its person's stretch. */
interface Held<Ref extends MessageRef> {
  ref: Ref;
  /** What it shows now, so an unchanged message is not edited again; empty after a restart. */
  shown: string;
  /** When it was sent, so a held farewell of a stretch long gone is let go. */
  sentAt: number;
}

/** A stretch never lasts longer than this; a farewell older than it is let go. */
const KEEP_MS = 36 * 3_600_000;

/**
 * The farewell of notifications design 5.8. It polls the core's feed and sends each chat's farewell
 * once per stretch of presence, without a sound, then edits it while the feed lists it with other
 * words. It never removes one: a farewell the feed stops listing stays as it was. After a restart
 * it edits the farewells the record kept.
 */
export class Farewells<Ref extends MessageRef = number> {
  readonly #options: FarewellsOptions<Ref>;
  readonly #held = new Map<string, Held<Ref>>();
  /** Farewells recorded before a restart, by chat and location, newest last. */
  #recorded: Array<{ key: string; ref: Ref; sentAt: number }> = [];
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: FarewellsOptions<Ref>) {
    this.#options = options;
  }

  async start(): Promise<void> {
    const recorded = (await this.#options.record?.editable()) ?? [];
    this.#recorded = recorded
      .filter(
        (message) =>
          message.state === 'farewell' && message.locationId !== null && message.removedAt == null,
      )
      .map((message) => ({
        key: `${message.address}|${message.locationId}`,
        ref: this.#options.refOf?.(message.ref) ?? (Number(message.ref) as Ref),
        sentAt: new Date(message.sentAt).getTime(),
      }));
    this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  refresh(): Promise<void> {
    this.#running ??= this.poll()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async poll(): Promise<void> {
    const { data, error } = await this.#options.client.GET('/api/channel-links/farewells', {
      params: { query: { channel: this.#options.channel } },
    });
    if (data === undefined) throw error ?? new Error('Could not read the farewells');
    const now = this.#options.clock.now();
    for (const [key, held] of this.#held) {
      if (now.getTime() - held.sentAt > KEEP_MS) this.#held.delete(key);
    }
    for (const item of data) {
      try {
        await this.#follow(item, now);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  async #follow(item: FarewellItem, now: Date): Promise<void> {
    const chat = `${item.address}|${item.location.id}`;
    const key = `${chat}|${item.stretchFrom}`;
    const text = farewellText(item, now);
    let held = this.#held.get(key);
    if (held === undefined) {
      const stretchFrom = new Date(item.stretchFrom).getTime();
      const before = this.#recorded.find(
        (recorded) => recorded.key === chat && recorded.sentAt >= stretchFrom,
      );
      if (before !== undefined) {
        held = { ref: before.ref, shown: '', sentAt: before.sentAt };
        this.#held.set(key, held);
      }
    }
    if (held === undefined) {
      const link = await this.#options.links.get(item.address);
      if (link === null || !link.notify) return;
      const ref = await this.#options.send(item.address, text, [], false);
      this.#options.record?.sent(item.address, ref, {
        shelf: 'visit',
        state: 'farewell',
        locationId: item.location.id,
        printerIds: [...item.waits, ...item.printing].map((printer) => printer.printerId),
        notificationIds: [],
        rang: false,
      });
      this.#held.set(key, { ref, shown: text, sentAt: now.getTime() });
      this.#options.apologies?.owe(item.address, new Date(item.until));
      return;
    }
    if (held.shown === text) return;
    try {
      await this.#options.edit(item.address, held.ref, text, []);
      this.#options.record?.edited(item.address, held.ref, {
        printerIds: [...item.waits, ...item.printing].map((printer) => printer.printerId),
      });
    } catch (error) {
      if (this.#options.cannotEdit?.(error) !== true) throw error;
    }
    held.shown = text;
  }
}
