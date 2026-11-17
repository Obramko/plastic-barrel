import { addDays, type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import { endTime, type Language, languageOf, shiftEndText } from './messages.ts';
import type { ChannelRecord } from './record.ts';
import type { ReminderButton } from './reminders.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Entry =
  paths['/api/channel-links/shift-end-questions']['get']['responses'][200]['content']['application/json'][number];
type Question = Entry['question'];

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A press of an answer: `pb:se:<location>:t:<minute>` stays until that minute since the epoch,
 * `:o` asks for another time, `:u` is "Don't know yet", `:s` is "Don't ask today". At most 59
 * bytes, within Telegram's 64.
 */
export const SHIFT_END_DATA = new RegExp(`^pb:se:(${ID}):([tous])(?::(\\d+))?$`);

export function shiftEndButtonData(locationId: string, kind: 't' | 'o' | 'u' | 's', until?: Date) {
  return until === undefined
    ? `pb:se:${locationId}:${kind}`
    : `pb:se:${locationId}:${kind}:${Math.round(until.getTime() / 60_000)}`;
}

export interface ShiftEndQuestionsOptions {
  client: Client;
  /** Sends one message to a chat and returns its message id. */
  send: (address: string, text: string, buttons: ReminderButton[][]) => Promise<number>;
  /** Replaces the text and buttons of a message sent before. */
  edit: (
    address: string,
    messageId: number,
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

/** `send` and `edit` through a grammY bot, with the buttons as rows of an inline keyboard. */
export function rowsOutbox(api: Bot['api']): Pick<ShiftEndQuestionsOptions, 'send' | 'edit'> {
  const markup = (rows: ReminderButton[][]) => ({
    reply_markup: {
      inline_keyboard: rows.map((row) =>
        row.map((button) => ({ text: button.text, callback_data: button.data })),
      ),
    },
  });
  return {
    send: async (address, message, rows) =>
      (await api.sendMessage(address, message, markup(rows))).message_id,
    edit: (address, messageId, message, rows) =>
      api.editMessageText(address, messageId, message, markup(rows)),
  };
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
  const head = texts.question(question.severalLocations ? question.location.name : null);
  const answeredSince =
    question.answeredAt !== null && question.answeredAt >= asked ? question.answer : null;
  if (answeredSince === 'time' && question.answeredUntil !== null) {
    return { text: `${head}\n${texts.noted(time(question.answeredUntil))}`, buttons: [] };
  }
  if (answeredSince === 'unknown') return { text: `${head}\n${texts.notedUnknown}`, buttons: [] };
  if (answeredSince === 'stop_today') return { text: `${head}\n${texts.notedStop}`, buttons: [] };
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
        { text: texts.stopButton, data: shiftEndButtonData(location, 's') },
      ],
    ].filter((row) => row.length > 0),
  };
}

interface Sent {
  askedAt: string;
  /** -1 for a question found at the first poll, which was sent before a restart. */
  messageId: number;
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
export class ShiftEndQuestionMessages {
  readonly #options: ShiftEndQuestionsOptions;
  readonly #sent = new Map<string, Sent>();
  #primed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(options: ShiftEndQuestionsOptions) {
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
      params: { query: { channel: 'telegram' } },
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
      const sent = (messageId: number): Sent => ({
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
          this.#sent.set(key, sent(-1));
          continue;
        }
        // A chat with notifications off is not asked; once they are on, the next ask goes out.
        const link = await this.#options.links?.get(address);
        if (link?.notify === false) continue;
        // The message of the ask before keeps its text and loses its buttons.
        if (last !== undefined && last.messageId >= 0 && last.hasButtons) {
          await this.#options.edit(address, last.messageId, last.text, []);
          this.#options.record?.edited(address, last.messageId);
        }
        const messageId = await this.#options.send(address, view.text, view.buttons);
        // The question is about who is on site for the visits: the visit shelf, and it rings.
        this.#options.record?.sent(address, messageId, {
          shelf: 'visit',
          locationId: question.location.id,
          printerIds: question.waiting.map((printer) => printer.id),
        });
        this.#sent.set(key, sent(messageId));
        continue;
      }
      if (last.shown === shown || last.messageId < 0) continue;
      await this.#options.edit(address, last.messageId, view.text, view.buttons);
      this.#options.record?.edited(address, last.messageId);
      this.#sent.set(key, sent(last.messageId));
    }
  }
}

export interface ShiftEndAnswersDeps {
  client: Client;
  clock: Clock;
  /** Called after an answer went through, so the question's message is edited at once. */
  onAnswered?: () => Promise<void> | void;
}

/**
 * The answers to the question until when (shift-end spec 7): a press of a time, "Don't know yet" or
 * "Don't ask today" answers for the private chat's person; "Other time" asks for a time and takes the
 * next message of that chat that reads as one.
 */
export function addShiftEndAnswers(bot: Bot, deps: ShiftEndAnswersDeps): void {
  /** Chats that were asked for another time, with the location and its time zone. */
  const typing = new Map<string, { locationId: string; zone: string; until: number }>();

  async function send(
    address: string,
    locationId: string,
    body: { answer: 'time'; until: string } | { answer: 'unknown' | 'stop_today' },
  ): Promise<boolean> {
    const { response } = await deps.client.POST(
      '/api/channel-links/{channel}/{address}/shift-end',
      { params: { path: { channel: 'telegram', address } }, body: { locationId, ...body } },
    );
    if (!response.ok) return false;
    await deps.onAnswered?.();
    return true;
  }

  /** The time zone of the location, from the chat's open question. */
  async function zoneOf(address: string, locationId: string): Promise<string> {
    const { data } = await deps.client.GET('/api/channel-links/shift-end-questions', {
      params: { query: { channel: 'telegram' } },
    });
    const entry = data?.find(
      (candidate) => candidate.address === address && candidate.question.location.id === locationId,
    );
    return entry?.question.timeZone ?? 'UTC';
  }

  const textsOf = (ctx: Context) => shiftEndText(languageOf(ctx.from?.language_code));

  bot.callbackQuery(SHIFT_END_DATA, async (ctx) => {
    const address = String(ctx.chat?.id ?? '');
    const texts = textsOf(ctx);
    const [, locationId = '', kind, minute] = ctx.match;
    if (ctx.chat?.type !== 'private') {
      await ctx.answerCallbackQuery({ text: texts.closed, show_alert: true });
      return;
    }
    if (kind === 'o') {
      await ctx.answerCallbackQuery();
      typing.set(address, {
        locationId,
        zone: await zoneOf(address, locationId),
        until: deps.clock.now().getTime() + 15 * 60_000,
      });
      await ctx.reply(texts.typeTime, { reply_markup: { force_reply: true } });
      return;
    }
    const body =
      kind === 't'
        ? { answer: 'time' as const, until: new Date(Number(minute) * 60_000).toISOString() }
        : { answer: kind === 'u' ? ('unknown' as const) : ('stop_today' as const) };
    const ok = await send(address, locationId, body);
    await ctx.answerCallbackQuery(ok ? {} : { text: texts.closed, show_alert: true });
  });

  bot.on('message:text', async (ctx, next) => {
    const address = String(ctx.chat.id);
    const waiting = typing.get(address);
    if (waiting === undefined) return next();
    const now = deps.clock.now();
    // A command, or a prompt left unanswered for a quarter of an hour, ends the wait for a time.
    if (waiting.until < now.getTime() || ctx.message.text.startsWith('/')) {
      typing.delete(address);
      return next();
    }
    const texts = textsOf(ctx);
    const match = /^\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/.exec(ctx.message.text);
    if (match === null) return ctx.reply(texts.notATime);
    typing.delete(address);
    const hhmm = `${(match[1] ?? '').padStart(2, '0')}:${match[2]}`;
    const today = localDate(now, waiting.zone);
    const instant = localToInstant(today, hhmm, waiting.zone);
    // A time that has passed today means that time tomorrow, as with /staying.
    const until = instant < now ? localToInstant(addDays(today, 1), hhmm, waiting.zone) : instant;
    const ok = await send(address, waiting.locationId, {
      answer: 'time',
      until: until.toISOString(),
    });
    if (!ok) return ctx.reply(texts.closed);
  });
}
