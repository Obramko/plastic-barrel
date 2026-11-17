import {
  type ButtonRow,
  languageOf,
  PRESENCE_COMMANDS,
  PRESENCE_OPTION_DATA,
  PresenceFlow,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { LinkCache } from './links.ts';

export { parsePresence, presenceWords } from '@plastic-barrel/channel-kit';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface PresenceDeps {
  client: Client;
  links: LinkCache;
  clock: Clock;
}

function keyboard(rows: ButtonRow[]) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((button) => ({ text: button.text, callback_data: button.data })),
    ),
  };
}

/**
 * Presence commands of a private chat (scheduler spec 4.2) in Telegram: the channel kit's
 * `PresenceFlow` decides what to answer; this sends it, with the questions' buttons as an inline
 * keyboard, and passes on presses and the answer typed after "Other time…".
 */
export function addPresenceCommands(bot: Bot, deps: PresenceDeps): void {
  const flow = new PresenceFlow({ client: deps.client, channel: 'telegram', clock: deps.clock });
  const chatOf = (ctx: Context) => deps.links.get(String(ctx.chat?.id ?? ''));
  const fallback = (ctx: Context) => languageOf(ctx.from?.language_code);

  for (const command of PRESENCE_COMMANDS) {
    bot.command(command, async (ctx) => {
      const answer = await flow.command(await chatOf(ctx), fallback(ctx), command, ctx.match);
      const sent = await ctx.reply(
        answer.text,
        answer.rows.length === 0 ? {} : { reply_markup: keyboard(answer.rows) },
      );
      answer.asked?.(sent.message_id);
    });
  }

  bot.callbackQuery(PRESENCE_OPTION_DATA, async (ctx) => {
    const result = await flow.option(
      await chatOf(ctx),
      fallback(ctx),
      String(ctx.chat?.id ?? ''),
      ctx.callbackQuery.message?.message_id ?? null,
      Number(ctx.match[1]),
    );
    if ('notice' in result) {
      await ctx.answerCallbackQuery({ text: result.notice, show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      result.edit,
      result.rows.length === 0 ? {} : { reply_markup: keyboard(result.rows) },
    );
  });

  // The answer typed after "Other time…".
  bot.on('message:text', async (ctx, next) => {
    if (!flow.awaitsText(String(ctx.chat.id))) return next();
    const answer = await flow.typed(
      await chatOf(ctx),
      fallback(ctx),
      String(ctx.chat.id),
      ctx.message.text,
    );
    if (answer === null) return next();
    await ctx.reply(answer);
  });
}
