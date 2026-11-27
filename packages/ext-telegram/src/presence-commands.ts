import {
  type ButtonRow,
  type ChannelLink,
  dayText,
  languageOf,
  PRESENCE_COMMANDS,
  PRESENCE_OPTION_DATA,
  type PresenceCommand,
  PresenceFlow,
  type PresenceFlowDeps,
  text,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import { GROUP_PRESENCE_DATA } from './head.ts';
import type { LinkCache } from './links.ts';

export { parsePresence, presenceWords } from '@plastic-barrel/channel-kit';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface PresenceDeps {
  client: Client;
  links: LinkCache;
  clock: Clock;
  /** Called once a change was written, with the group whose button started it, if any. */
  onNoted?: PresenceFlowDeps['onNoted'];
}

function keyboard(rows: ButtonRow[]) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((button) => ({ text: button.text, callback_data: button.data })),
    ),
  };
}

/**
 * The words a presence button under a group's head says for the presser: "now" for leaving and
 * "today" for not coming, which act at once, and the group's location when the farm has several
 * and the group follows one. Other buttons ask for the time.
 */
async function groupWords(
  client: Client,
  group: ChannelLink,
  command: PresenceCommand,
): Promise<string> {
  const { data: locations } = await client.GET('/api/locations');
  const own = group.settings?.locationId ?? null;
  const fixed =
    own === null
      ? locations?.length === 1
        ? locations[0]
        : undefined
      : locations?.find((location) => location.id === own);
  if (fixed === undefined) return '';
  const several = (locations?.length ?? 0) > 1;
  const word = command === 'leaving' ? 'now' : command === 'skip' ? 'today' : '';
  return [word, several ? fixed.name : ''].filter((part) => part !== '').join(' ');
}

/**
 * Presence commands of a private chat (scheduler spec 4.2) in Telegram: the channel kit's
 * `PresenceFlow` decides what to answer; this sends it, with the questions' buttons as an inline
 * keyboard, and passes on presses and the answer typed after "Other time…".
 *
 * The presence buttons under a group's head message act for whoever pressed them, through their
 * own private chat with the bot: **Leaving now** and **Not coming today** at once, with a short
 * answer on the button; the others ask for the time in that private chat, as the command would.
 * Someone without a linked private chat is asked to link it first.
 */
export function addPresenceCommands(bot: Bot, deps: PresenceDeps): void {
  const flow = new PresenceFlow({
    client: deps.client,
    channel: 'telegram',
    clock: deps.clock,
    ...(deps.onNoted === undefined ? {} : { onNoted: deps.onNoted }),
  });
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

  bot.callbackQuery(GROUP_PRESENCE_DATA, async (ctx) => {
    const group = await chatOf(ctx);
    if (group === null || group.chatKind !== 'group') return ctx.answerCallbackQuery();
    const sender = await deps.links.byActor(String(ctx.from.id));
    if (sender === null || sender.chatKind !== 'private') {
      return ctx.answerCallbackQuery({
        text: text(group.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    const command = ctx.match[1] as PresenceCommand;
    const typed = await groupWords(deps.client, group, command);
    const answer = await flow.command(sender, sender.language, command, typed, group.address);
    if (answer.asked === undefined) {
      return ctx.answerCallbackQuery({ text: answer.text, show_alert: answer.noted !== true });
    }
    const sent = await ctx.api
      .sendMessage(
        sender.address,
        answer.text,
        answer.rows.length === 0 ? {} : { reply_markup: keyboard(answer.rows) },
      )
      .catch(() => null);
    if (sent === null) {
      // The person blocked the bot or never started their private chat with it.
      return ctx.answerCallbackQuery({
        text: text(group.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    answer.asked(sent.message_id);
    return ctx.answerCallbackQuery({ text: dayText(sender.language).askedInPrivate });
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
