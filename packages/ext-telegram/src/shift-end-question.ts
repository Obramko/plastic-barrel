import {
  answerShiftEnd,
  languageOf,
  type ReminderButton,
  SHIFT_END_DATA,
  type ShiftEndAnswer,
  type ShiftEndQuestionsOptions,
  shiftEndAnswerOf,
  shiftEndText,
  shiftEndZone,
  typedShiftEnd,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { LinkCache } from './links.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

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

export interface ShiftEndAnswersDeps {
  client: Client;
  clock: Clock;
  /** The linked chats, whose language the answers are in. */
  links: Pick<LinkCache, 'get'>;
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

  async function send(address: string, locationId: string, body: ShiftEndAnswer): Promise<boolean> {
    if (!(await answerShiftEnd(deps.client, 'telegram', address, locationId, body))) return false;
    await deps.onAnswered?.();
    return true;
  }

  // A linked chat reads its link's language (spec 4.8.4a); any other chat its app's.
  const textsOf = async (ctx: Context) => {
    const link = await deps.links.get(String(ctx.chat?.id ?? '')).catch(() => null);
    return shiftEndText(link?.language ?? languageOf(ctx.from?.language_code));
  };

  bot.callbackQuery(SHIFT_END_DATA, async (ctx) => {
    const address = String(ctx.chat?.id ?? '');
    const texts = await textsOf(ctx);
    const [, locationId = '', kind, minute] = ctx.match;
    if (ctx.chat?.type !== 'private') {
      await ctx.answerCallbackQuery({ text: texts.closed, show_alert: true });
      return;
    }
    if (kind === 'o') {
      await ctx.answerCallbackQuery();
      typing.set(address, {
        locationId,
        zone: await shiftEndZone(deps.client, 'telegram', address, locationId),
        until: deps.clock.now().getTime() + 15 * 60_000,
      });
      await ctx.reply(texts.typeTime, { reply_markup: { force_reply: true } });
      return;
    }
    const body = shiftEndAnswerOf(kind ?? '', minute);
    if (body === null) return;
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
    const texts = await textsOf(ctx);
    const until = typedShiftEnd(ctx.message.text, waiting.zone, now);
    if (until === null) return ctx.reply(texts.notATime);
    typing.delete(address);
    const ok = await send(address, waiting.locationId, { answer: 'time', until });
    if (!ok) return ctx.reply(texts.closed);
  });
}
