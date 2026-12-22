import { CONFIRM_DATA, languageOf, StartConfirmation, text } from '@plastic-barrel/channel-kit';
import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { LinkCache, TelegramLink } from './links.ts';

export { CONFIRM_DATA, confirmButtonData } from '@plastic-barrel/channel-kit';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface StartConfirmationDeps {
  client: Client;
  links: LinkCache;
  /** The web app's address, for a link to each printer's page; none without it. */
  webUrl?: string;
  clock?: Clock;
  onError?: (error: unknown) => void;
}

/**
 * The bot's side of start confirmation (M3 plan Task 7.6) in Telegram: the channel kit's
 * `StartConfirmation` decides what `/confirm` lists and what a press does; this sends the list with
 * an inline keyboard and, after a press, takes the pressed printer's buttons off. A press in a group
 * acts for the person who pressed, through their own private chat with the bot.
 */
export function addStartConfirmation(bot: Bot, deps: StartConfirmationDeps): void {
  const confirmation = new StartConfirmation({
    client: deps.client,
    channel: 'telegram',
    clock: deps.clock ?? systemClock,
    ...(deps.webUrl === undefined ? {} : { webUrl: deps.webUrl }),
    ...(deps.onError === undefined ? {} : { onError: deps.onError }),
  });

  /** The chat's link and the person behind the message: the chat itself, or in a group the sender's private link. */
  async function people(
    ctx: Context,
  ): Promise<{ chat: TelegramLink | null; sender: TelegramLink | null }> {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) return { chat, sender: null };
    if (ctx.chat?.type === 'private') return { chat, sender: chat };
    return { chat, sender: await deps.links.byActor(String(ctx.from?.id ?? '')) };
  }

  bot.command('confirm', async (ctx) => {
    const { chat, sender } = await people(ctx);
    if (chat === null) {
      return ctx.reply(text(languageOf(ctx.from?.language_code)).help);
    }
    const reply = await confirmation.command(chat, sender, ctx.match);
    return ctx.reply(reply.text, {
      link_preview_options: { is_disabled: true },
      ...(reply.rows.length === 0
        ? {}
        : {
            reply_markup: {
              inline_keyboard: reply.rows.map((row) =>
                row.map((button) => ({ text: button.text, callback_data: button.data })),
              ),
            },
          }),
    });
  });

  bot.callbackQuery(CONFIRM_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const save = ctx.match[2] === 's';
    const { chat, sender } = await people(ctx);
    if (chat === null) return ctx.answerCallbackQuery();
    if (sender === null) {
      return ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    const result = await confirmation.press(chat, sender, printerId, save, ctx.match[3]);
    await ctx.answerCallbackQuery({ text: result.notice });
    if (!result.ok) return;
    // The printer is done with; the other printers keep their buttons.
    const keyboard = ctx.callbackQuery.message?.reply_markup?.inline_keyboard ?? [];
    const kept = keyboard.filter(
      (row) =>
        !row.some(
          (button) => 'callback_data' in button && button.callback_data?.includes(printerId),
        ),
    );
    await ctx
      .editMessageReplyMarkup({ reply_markup: { inline_keyboard: kept } })
      .catch((error: unknown) => deps.onError?.(error));
  });
}
