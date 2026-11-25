import { addDays, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { endTime, type Language, languageOf, shiftEndText } from './messages.ts';
import type { ChannelRecord, MessageRef } from './record.ts';
import type { ReminderButton } from './reminders.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Entry =
  paths['/api/channel-links/shift-end-questions']['get']['responses'][200]['content']['application/json'][number];
type Question = Entry['question'];

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A press of an answer: `pb:se:<location>:t:<minute>` stays until that minute since the epoch,
 * `:o` asks for another time, `:u` is "Don't know yet", `:s` is "Don't ask today". At most 59
 * bytes, within Telegram's 64 for callback data.
 */
export const SHIFT_END_DATA = new RegExp(`^pb:se:(${ID}):([tous])(?::(\\d+))?$`);

export function shiftEndButtonData(locationId: string, kind: 't' | 'o' | 'u' | 's', until?: Date) {
  return until === undefined
    ? `pb:se:${locationId}:${kind}`
    : `pb:se:${locationId}:${kind}:${Math.round(until.getTime() / 60_000)}`;
}

/** `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat. */
export interface ShiftEndQuestionsOptions<Ref extends MessageRef = number> {
  client: Client;
  /** The channel whose chats are asked, such as `telegram`. */
  channel: string;
  /** Sends one message to a chat and returns its message ref. */
  send: (address: string, text: string, buttons: ReminderButton[][]) => Promise<Ref>;
  /** Replaces the text and buttons of a message sent before. */
  edit: (
    address: string,
    messageId: Ref,
    text: string,
    buttons: ReminderButton[][],
  ) => Promise<unknown>;
  /**
   * The linked chats, so a chat with notifications off is not asked (Google spec 6.1); without it,
   * every chat the core names is asked.
   */
  links?: { get(address: string): Promise<{ notify: boolean } | null> };
  /** How often the core is asked for the questions; one goes out at most this late. */
  pollMs?: number;
  /** Where every question sent and every edit of one is reported (notifications plan R2). */
  record?: Pick<ChannelRecord, 'sent' | 'edited'>;
  onError?: (error: unknown) => void;
}

/** What a question says in a chat now, and its buttons (shift-end spec 5.4, 6, 8.3). */
export function viewOf(
  question: Question,
  language: Language,
): { text: string; buttons: ReminderButton[][] } {
  const texts = shiftEndText(language);
  const zone = question.timeZone;
  const asked = question.askedAt ?? new Date(0).toISOString();
  const time = (at: string) => endTime(language, zone, at, asked);
  // A person off their presence is asked whether they are at the farm (shift-end spec 9), and
  // "Don't ask today" is their "Leaving now".
  const offShift = question.kind === 'off_shift';
  const place = question.severalLocations ? question.location.name : null;
  const head = offShift ? texts.atFarm(place) : texts.question(place);
  const answeredSince =
    question.answeredAt !== null && question.answeredAt >= asked ? question.answer : null;
  if (answeredSince === 'time' && question.answeredUntil !== null) {
    return { text: `${head}\n${texts.noted(time(question.answeredUntil))}`, buttons: [] };
  }
  if (answeredSince === 'unknown') return { text: `${head}\n${texts.notedUnknown}`, buttons: [] };
  if (answeredSince === 'stop_today') {
    return { text: `${head}\n${offShift ? texts.notedLeaving : texts.notedStop}`, buttons: [] };
  }
  const { outcome } = question;
  if (outcome !== null) {
    const lines = outcome.printers.map((printer) =>
      printer.plateName === null || printer.endsAt === null
        ? texts.waitLine(printer.printerName)
        : texts.printLine(printer.printerName, printer.plateName, time(printer.endsAt)),
    );
    return {
      text: `${head}\n${texts.noAnswer(time(outcome.at), outcome.started, time(outcome.plannedFor), lines)}`,
      buttons: [],
    };
  }
  const location = question.location.id;
  const times = question.choices.map((choice) => ({
    text: time(choice.until),
    data: shiftEndButtonData(location, 't', new Date(choice.until)),
  }));
  const waiting =
    question.waitsUntil === null || question.waiting.length === 0
      ? ''
      : `\n${texts.waiting(
          question.waiting.map((printer) => printer.name),
          time(question.waitsUntil),
        )}`;
  return {
    text: `${head}${waiting}`,
    buttons: [
      times.slice(0, 3),
      times.slice(3),
      [{ text: texts.otherButton, data: shiftEndButtonData(location, 'o') }],
      [
        { text: texts.unknownButton, data: shiftEndButtonData(location, 'u') },
        {
          text: offShift ? texts.leavingButton : texts.stopButton,
          data: shiftEndButtonData(location, 's'),
        },
      ],
    ].filter((row) => row.length > 0),
  };
}

interface Sent<Ref extends MessageRef> {
  askedAt: string;
  /** Null for a question found at the first poll, which was sent before a restart. */
  messageId: Ref | null;
  text: string;
  hasButtons: boolean;
  shown: string;
}

/**
 * Asks linked private chats until when their person stays (shift-end spec 8.2). The core says which
 * questions a chat asked today (`GET /api/channel-links/shift-end-questions`); this sends each one
 * once per `askedAt` and edits it when it is answered, anywhere, or its wait runs out. What the
 * first poll finds counts as sent, so a restart does not ask again. Message ids are kept in memory
 * only.
 */
export class ShiftEndQuestionMessages<Ref extends MessageRef = number> {
  readonly #options: ShiftEndQuestionsOptions<Ref>;
  readonly #sent = new Map<string, Sent<Ref>>();
  #primed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(options: ShiftEndQuestionsOptions<Ref>) {
    this.#options = options;
  }

  async start(): Promise<void> {
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Polls now, or once more right after the poll in progress; errors go to `onError`. */
  refresh(): Promise<void> {
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      do {
        this.#again = false;
        try {
          await this.poll();
        } catch (error) {
          this.#options.onError?.(error);
        }
      } while (this.#again);
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async poll(): Promise<void> {
    const { data } = await this.#options.client.GET('/api/channel-links/shift-end-questions', {
      params: { query: { channel: this.#options.channel } },
    });
    if (data === undefined) throw new Error('Could not read the questions until when');
    const primed = this.#primed;
    this.#primed = true;
    for (const entry of data) {
      const { question, address } = entry;
      if (question.askedAt === null) continue;
      const key = `${address}|${question.id}`;
      const view = viewOf(question, languageOf(entry.language));
      const shown = JSON.stringify(view);
      const sent = (messageId: Ref | null): Sent<Ref> => ({
        askedAt: question.askedAt ?? '',
        messageId,
        text: view.text,
        hasButtons: view.buttons.length > 0,
        shown,
      });
      const last = this.#sent.get(key);
      if (last === undefined || last.askedAt !== question.askedAt) {
        // A question asked before a restart was sent then; it is not asked twice.
        if (!primed) {
          this.#sent.set(key, sent(null));
          continue;
        }
        // A chat with notifications off is not asked; once they are on, the next ask goes out.
        const link = await this.#options.links?.get(address);
        if (link?.notify === false) continue;
        // The message of the ask before keeps its text and loses its buttons.
        if (last !== undefined && last.messageId !== null && last.hasButtons) {
          await this.#options.edit(address, last.messageId, last.text, []);
          this.#options.record?.edited(address, last.messageId);
        }
        const messageId = await this.#options.send(address, view.text, view.buttons);
        // The question is about who is on site for the visits: the visit shelf, and it rings.
        this.#options.record?.sent(address, messageId, {
          shelf: 'visit',
          locationId: question.location.id,
          // The printers the answer is about: those its times would clear.
          printerIds: [
            ...new Set(question.choices.flatMap((choice) => choice.printers.map((p) => p.id))),
          ],
        });
        this.#sent.set(key, sent(messageId));
        continue;
      }
      if (last.shown === shown || last.messageId === null) continue;
      await this.#options.edit(address, last.messageId, view.text, view.buttons);
      this.#options.record?.edited(address, last.messageId);
      this.#sent.set(key, sent(last.messageId));
    }
  }
}

/** An answer to the question until when, as `POST …/shift-end` takes it. */
export type ShiftEndAnswer =
  | { answer: 'time'; until: string }
  | { answer: 'unknown' | 'stop_today' };

/** The answer a press of `SHIFT_END_DATA` gives, or null for "Other time", which asks for one. */
export function shiftEndAnswerOf(kind: string, minute: string | undefined): ShiftEndAnswer | null {
  if (kind === 'o') return null;
  if (kind === 't')
    return { answer: 'time', until: new Date(Number(minute) * 60_000).toISOString() };
  return { answer: kind === 'u' ? 'unknown' : 'stop_today' };
}

/**
 * Answers the question until when for the private chat's person; false when the core refused,
 * as when the question closed.
 */
export async function answerShiftEnd(
  client: Client,
  channel: string,
  address: string,
  locationId: string,
  body: ShiftEndAnswer,
): Promise<boolean> {
  const { response } = await client.POST('/api/channel-links/{channel}/{address}/shift-end', {
    params: { path: { channel, address } },
    body: { locationId, ...body },
  });
  return response.ok;
}

/** The time zone of the location, from the chat's open question; UTC when it has none. */
export async function shiftEndZone(
  client: Client,
  channel: string,
  address: string,
  locationId: string,
): Promise<string> {
  const { data } = await client.GET('/api/channel-links/shift-end-questions', {
    params: { query: { channel } },
  });
  const entry = data?.find(
    (candidate) => candidate.address === address && candidate.question.location.id === locationId,
  );
  return entry?.question.timeZone ?? 'UTC';
}

/**
 * A typed time of day ("23:00", "7.30") as the next such moment in `zone`: a time that has passed
 * today means that time tomorrow, as with /staying. Null for anything that is not a time.
 */
export function typedShiftEnd(typed: string, zone: string, now: Date): string | null {
  const match = /^\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/.exec(typed);
  if (match === null) return null;
  const hhmm = `${(match[1] ?? '').padStart(2, '0')}:${match[2]}`;
  const today = localDate(now, zone);
  const instant = localToInstant(today, hhmm, zone);
  return (instant < now ? localToInstant(addDays(today, 1), hhmm, zone) : instant).toISOString();
}
