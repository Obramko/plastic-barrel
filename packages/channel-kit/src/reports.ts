import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { ChannelLink, LinkCache } from './links.ts';
import { endTime, type Language, notificationLine } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** A report as `POST /api/channel-links/{channel}/{address}/reports` hands it out. */
export type QuietReport =
  paths['/api/channel-links/{channel}/{address}/reports']['post']['responses'][200]['content']['application/json'];

/** How long after its time a report is still asked for, as the server allows. */
const LATE_MS = 2 * 3_600_000;
/** Names a report lists before it counts the rest. */
const MAX_NAMES = 10;
/** Held notifications a morning report lists before it counts the rest. */
const MAX_HELD = 10;

const PLATES: Record<Language, Record<Intl.LDMLPluralRule, string>> = {
  en: {
    zero: 'plates',
    one: 'plate',
    two: 'plates',
    few: 'plates',
    many: 'plates',
    other: 'plates',
  },
  uk: { zero: 'плит', one: 'плита', two: 'плити', few: 'плити', many: 'плит', other: 'плити' },
};

const REPORT = {
  en: {
    quietNight: 'Quiet night: nothing finished or failed.',
    overnight: (finished: number, failed: number) =>
      `Overnight: ${finished} finished, ${failed} failed`,
    waiting: (plates: string) => `${plates} wait to be cleared.`,
    waitingOne: (plates: string) => `${plates} waits to be cleared.`,
    firstVisit: (time: string) => `First visit at ${time}.`,
    held: 'Held for this report:',
    more: (count: number) => `and ${count} more`,
    through: 'Printing through the night:',
    beforeMorning: (time: string) => `Done before ${time}, standing until then:`,
    free: 'Free with nothing to do:',
    until: (time: string) => `until ${time}`,
    quietEvening: 'Quiet evening: nothing prints tonight and no printer is free.',
  },
  uk: {
    quietNight: 'Тиха ніч: нічого не завершилося, нічого не зірвалося.',
    overnight: (finished: number, failed: number) =>
      `За ніч: завершено ${finished}, не вдалося ${failed}`,
    waiting: (plates: string) => `Чекають на зняття: ${plates}.`,
    waitingOne: (plates: string) => `Чекає на зняття: ${plates}.`,
    firstVisit: (time: string) => `Перший візит о ${time}.`,
    held: 'Відкладено до цього звіту:',
    more: (count: number) => `і ще ${count}`,
    through: 'Друкують усю ніч:',
    beforeMorning: (time: string) => `Завершаться до ${time} і стоятимуть до ранку:`,
    free: 'Вільні без роботи:',
    until: (time: string) => `до ${time}`,
    quietEvening: 'Тихий вечір: уночі нічого не друкується, вільних принтерів немає.',
  },
} satisfies Record<Language, unknown>;

function plates(language: Language, count: number): string {
  return `${count} ${PLATES[language][new Intl.PluralRules(language).select(count)]}`;
}

function names(language: Language, list: readonly string[]): string {
  const shown = list.slice(0, MAX_NAMES).join(', ');
  const rest = list.length - MAX_NAMES;
  return rest > 0 ? `${shown} ${REPORT[language].more(rest)}` : shown;
}

/**
 * What a report says in the chat's language and time zone (release spec 5.5). A night where nothing
 * happened is one short line, never an empty template.
 */
export function reportText(
  language: Language,
  timeZone: string,
  report: QuietReport,
  now: Date,
): string {
  const texts = REPORT[language];
  const time = (at: string) => endTime(language, timeZone, at, now.toISOString());
  if (report.kind === 'evening') {
    const lines: string[] = [];
    if (report.through.length > 0) {
      const through = report.through.map((print) =>
        print.endsAt === null ? print.name : `${print.name} (${texts.until(time(print.endsAt))})`,
      );
      lines.push(`${texts.through} ${names(language, through)}.`);
    }
    if (report.beforeMorning.length > 0) {
      const done = report.beforeMorning.map((print) => `${print.name} (${time(print.endsAt)})`);
      lines.push(`${texts.beforeMorning(time(report.morningAt))} ${names(language, done)}.`);
    }
    if (report.free.length > 0) lines.push(`${texts.free} ${names(language, report.free)}.`);
    return lines.length === 0 ? texts.quietEvening : lines.join('\n');
  }
  const after: string[] = [];
  if (report.waitingToClear > 0) {
    const count = plates(language, report.waitingToClear);
    after.push(report.waitingToClear === 1 ? texts.waitingOne(count) : texts.waiting(count));
  }
  if (report.firstVisitAt !== null) after.push(texts.firstVisit(time(report.firstVisitAt)));
  const quiet = report.finished === 0 && report.failed.length === 0 && report.held.length === 0;
  if (quiet) return [texts.quietNight, ...after].join(' ');
  const failures = report.failed.map((failure) => {
    const why = failure.detail ?? failure.reason;
    return why === null || why === '' ? failure.name : `${failure.name}: ${why}`;
  });
  const lines = [
    `${texts.overnight(report.finished, report.failed.length)}${
      failures.length === 0 ? '' : ` (${names(language, failures)})`
    }.`,
  ];
  if (after.length > 0) lines.push(after.join(' '));
  if (report.held.length > 0) {
    lines.push(texts.held);
    for (const held of report.held.slice(0, MAX_HELD)) {
      lines.push(
        notificationLine(
          language,
          held.kind,
          held.printerName,
          held.reason,
          null,
          null,
          null,
          held.detail,
        ),
      );
    }
    const rest = report.held.length - MAX_HELD;
    if (rest > 0) lines.push(`…${texts.more(rest)}`);
  }
  return lines.join('\n');
}

export interface QuietReportsOptions {
  client: Client;
  links: LinkCache;
  /** The channel's id in links, such as `telegram`. */
  channel: string;
  /**
   * Sends a report to the chat: in the day's thread where the group has one, else as a message of
   * its own. `kind` lets the channel choose the sound.
   */
  send: (link: ChannelLink, text: string, kind: QuietReport['kind']) => Promise<unknown>;
  clock: Clock;
  /** How often to look whether a report is due; a minute by default. */
  pollMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * The evening and morning reports of quiet hours (release spec 5.5). Each chat link lists the
 * reports due to it; once a report's time has come this takes it from the core, which hands each
 * out once however many times or channels ask, and sends what it says. A report more than two
 * hours late is left out: it would only confuse.
 */
export class QuietReports {
  readonly #options: QuietReportsOptions;
  /** Reports asked for already, by `address/kind/at`, with when. */
  readonly #asked = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: QuietReportsOptions) {
    this.#options = options;
  }

  async start(): Promise<void> {
    await this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#options.pollMs ?? 60_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Sends the reports that fell due. */
  tick(): Promise<void> {
    this.#running ??= this.#look()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #look(): Promise<void> {
    const now = this.#options.clock.now();
    for (const [key, at] of this.#asked) {
      if (now.getTime() - at > 2 * LATE_MS) this.#asked.delete(key);
    }
    for (const link of await this.#options.links.all()) {
      if (!link.notify || !link.permissions.includes('notifications.view')) continue;
      for (const due of link.quiet.reports) {
        const lateMs = now.getTime() - due.at.getTime();
        if (lateMs < 0 || lateMs > LATE_MS) continue;
        const key = `${link.address}/${due.kind}/${due.at.toISOString()}`;
        if (this.#asked.has(key)) continue;
        this.#asked.set(key, due.at.getTime());
        try {
          await this.#send(link, due.kind, due.at, now);
        } catch (error) {
          this.#options.onError?.(error);
        }
      }
    }
  }

  async #send(link: ChannelLink, kind: QuietReport['kind'], at: Date, now: Date): Promise<void> {
    const { data, response } = await this.#options.client.POST(
      '/api/channel-links/{channel}/{address}/reports',
      {
        params: { path: { channel: this.#options.channel, address: link.address } },
        body: { kind, at: at.toISOString() },
      },
    );
    // Taken by another look or not due any more: nothing to send.
    if (response.status === 409 || response.status === 404) return;
    if (data === undefined)
      throw new Error(`Could not take the ${kind} report (${response.status})`);
    await this.#options.send(link, reportText(link.language, link.timeZone, data, now), kind);
  }
}
