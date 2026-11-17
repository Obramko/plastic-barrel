import { type Clock, strayHeat, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot, type Context } from 'grammy';
import { addClearButtons, type ControlHost } from './clear-buttons.ts';
import { removeChatMenu, setChatMenu } from './commands.ts';
import { type LinkCache, pressParams } from './links.ts';
import { languageOf, statusText, text } from './messages.ts';
import { addPresenceCommands } from './presence-commands.ts';
import { addQuietCommand, ownAnswersRing, type QuietSends } from './quiet.ts';
import { type ChannelRecord, recording } from './record.ts';
import { BUTTON_DATA } from './reminders.ts';
import { addShiftEndAnswers } from './shift-end-question.ts';
import { addStartConfirmation } from './start-confirmation.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface BotDeps {
  token: string;
  /** Telegram Bot API root; tests point it at a fake server. */
  apiRoot?: string;
  client: Client;
  links: LinkCache;
  /** Tells /status which plates still cool; the system clock by default. */
  clock?: Clock;
  /** Called after someone said they are on the way or took it back, so reminders are edited. */
  onOnMyWayChange?: () => Promise<void> | void;
  /**
   * The messages the bot sent with clear and spool buttons, so a press takes the buttons off and
   * leaves a note; without it a press edits the message it came from.
   */
  buttons?: ControlHost;
  /** The web app's address, for links to a printer's page; none without it. */
  webUrl?: string;
  /** Where every press and every answer the bot sends is reported (notifications plan R2). */
  record?: ChannelRecord;
  /** Called after someone answered the question until when, so its message is edited. */
  onShiftEndAnswer?: () => Promise<void> | void;
  /**
   * Quiet hours (spec 4.8.3a): installed on the bot's API, so every message the bot sends to a
   * private chat in quiet hours goes out without a sound; without it, every message rings.
   */
  quiet?: QuietSends;
  onError?: (error: unknown) => void;
}

/** What the bot says to a press of "I'm going" or "Not going", by how the core answered. */
function answerText(
  texts: ReturnType<typeof text>,
  going: boolean,
  result: { ok: boolean; status: number; code: string | undefined },
): string {
  if (result.ok) return going ? texts.goingAnswer : texts.notGoingAnswer;
  if (result.status === 403) return texts.cannotOperate;
  if (result.code === 'link_not_found') return texts.notLinked;
  if (result.code === 'not_on_my_way') return texts.notOnYourWay;
  if (result.code === 'no_visit_planned') return texts.noVisit;
  if (result.code === 'location_required') return texts.locationRequired;
  if (result.code === 'location_not_found') return texts.locationGone;
  return texts.apiDown;
}

/**
 * Chat commands: /start, /start CODE (a deep link), /link CODE, /unlink, /status. Chats that are not
 * linked only ever get the help text, never anything about the farm. Messages without text, edited
 * messages and channel posts with media get no answer at all. A chat links as `private` or `group`
 * from its Telegram chat type.
 *
 * Presence commands (/leaving, /staying, /skip, /coming, /dropby) are in `presence-commands.ts`.
 *
 * The "I'm going" and "Not going" buttons under visit reminders (spec 4.8.6a) answer for the chat's
 * user in a private chat and for the person who pressed in a group, found by their own private chat
 * with the bot (a private chat's id is the Telegram user id), and for the location in the button's
 * data. Presses in chats that are not linked get an empty answer and change nothing.
 *
 * The buttons under "print finished" (Cleared, Cleared repeat, Rejects…) and under a runout
 * ("Spool replaced") are in `clear-buttons.ts`; /confirm and its buttons in `start-confirmation.ts`.
 */
export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(
    deps.token,
    deps.apiRoot === undefined ? {} : { client: { apiRoot: deps.apiRoot } },
  );
  if (deps.quiet !== undefined) bot.api.config.use(deps.quiet.transformer());
  if (deps.record !== undefined) bot.use(recording(deps.record));
  bot.use(ownAnswersRing());
  const t = (ctx: Context) => text(languageOf(ctx.from?.language_code));
  const address = (ctx: Context) => String(ctx.chat?.id ?? '');

  /** The link of the chat, or null when it has none or the core cannot say. */
  const linkOf = (ctx: Context) => deps.links.get(address(ctx)).catch(() => null);
  const menuFailed = (error: unknown) => deps.onError?.(error);

  // A linked chat reads its link's language (spec 4.8.4a); any other chat its app's.
  const help = async (ctx: Context) => {
    const chat = await linkOf(ctx);
    return ctx.reply((chat === null ? t(ctx) : text(chat.language)).help);
  };

  const link = async (ctx: Context, code: string) => {
    const { data, response } = await deps.client.POST('/api/channel-links/redeem', {
      body: {
        channel: 'telegram',
        address: address(ctx),
        code,
        chatKind: ctx.chat?.type === 'private' ? 'private' : 'group',
        // A private chat records whose it is, so a press of theirs in a group finds them.
        ...(ctx.chat?.type === 'private' && ctx.from !== undefined
          ? { actor: String(ctx.from.id) }
          : {}),
        ...(ctx.from?.language_code === undefined ? {} : { locale: ctx.from.language_code }),
      },
    });
    deps.links.invalidate();
    if (data !== undefined) {
      const chat = await linkOf(ctx);
      if (chat !== null) setChatMenu(bot.api, chat).catch(menuFailed);
      return ctx.reply((chat === null ? t(ctx) : text(chat.language)).linked(data.username));
    }
    return ctx.reply(response.status === 400 ? t(ctx).badCode : t(ctx).apiDown);
  };

  // A deep link `https://t.me/<bot>?start=CODE` arrives as `/start CODE` (spec 4.8.4b), so a code
  // after /start links the chat exactly like /link CODE.
  bot.command('start', (ctx) => {
    const code = ctx.match.trim();
    return code === '' ? help(ctx) : link(ctx, code);
  });
  bot.command('help', help);

  // /link without a code asks for it; the next message in the chat is the code.
  const awaitingCode = new Map<string, number>();
  bot.command('link', (ctx) => {
    const code = ctx.match.trim();
    if (code !== '') return link(ctx, code);
    awaitingCode.set(address(ctx), (deps.clock ?? systemClock).now().getTime() + 10 * 60_000);
    return ctx.reply(t(ctx).linkPrompt);
  });

  bot.command('unlink', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    await deps.client.DELETE('/api/channel-links/{channel}/{address}', {
      params: { path: { channel: 'telegram', address: address(ctx) } },
    });
    deps.links.invalidate();
    await removeChatMenu(bot.api, address(ctx)).catch(menuFailed);
    return ctx.reply(text(link.language).unlinked);
  });

  // A linked chat is answered in the language of its link (spec 4.8.4a), not of the sender's app.
  bot.command('status', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    const language = link.language;
    if (!link.permissions.includes('printers.view')) return ctx.reply(text(language).noPrinters);
    const [{ data }, runs, scheduler] = await Promise.all([
      deps.client.GET('/api/printers'),
      deps.client.GET('/api/print-runs', { params: { query: { open: true } } }),
      deps.client.GET('/api/scheduler/mode'),
    ]);
    if (data === undefined) return ctx.reply(text(language).apiDown);
    const now = (deps.clock ?? systemClock).now().toISOString();
    // Without the runs, no heat can be told apart from a start's: all of it counts as heating.
    const open = runs.data === undefined ? null : new Set(runs.data.map((run) => run.printerId));
    const printers = data.map((printer) => ({
      ...printer,
      strayHeat: open !== null && strayHeat(printer, open.has(printer.id)),
    }));
    // Without the mode the status goes out without its first line.
    const mode = scheduler.data?.mode ?? null;
    return ctx.reply(statusText(language, link.timeZone, printers, now, mode));
  });

  bot.callbackQuery(BUTTON_DATA, async (ctx) => {
    const chat = await deps.links.get(address(ctx));
    if (chat === null) return ctx.answerCallbackQuery();
    const sender =
      ctx.chat?.type === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null || sender.chatKind !== 'private') {
      return ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    const texts = text(sender.language);
    const by = pressParams(chat, sender, {});
    const going = ctx.match[1] === undefined;
    // A button from before locations has none; the core takes that for the only location.
    const query = {
      ...by.query,
      ...(ctx.match[2] === undefined ? {} : { locationId: ctx.match[2] }),
    };
    const path = by.path;
    let result: { ok: boolean; status: number; code: string | undefined };
    try {
      const { response, error } = going
        ? await deps.client.POST('/api/channel-links/{channel}/{address}/on-my-way', {
            params: { path, query },
          })
        : await deps.client.DELETE('/api/channel-links/{channel}/{address}/on-my-way', {
            params: { path, query },
          });
      result = { ok: response.ok, status: response.status, code: error?.code };
    } catch (error) {
      // plastic-barrel cannot be reached; the person still gets an answer, not a spinner.
      deps.onError?.(error);
      result = { ok: false, status: 0, code: undefined };
    }
    await ctx.answerCallbackQuery({ text: answerText(texts, going, result) });
    if (result.ok) await deps.onOnMyWayChange?.();
  });

  addClearButtons(bot, {
    client: deps.client,
    links: deps.links,
    buttons: deps.buttons,
    clock: deps.clock,
    onError: deps.onError,
  });

  addStartConfirmation(bot, {
    client: deps.client,
    links: deps.links,
    ...(deps.webUrl === undefined ? {} : { webUrl: deps.webUrl }),
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.onError === undefined ? {} : { onError: deps.onError }),
  });

  addShiftEndAnswers(bot, {
    client: deps.client,
    clock: deps.clock ?? systemClock,
    ...(deps.onShiftEndAnswer === undefined ? {} : { onAnswered: deps.onShiftEndAnswer }),
  });

  addQuietCommand(bot, {
    client: deps.client,
    links: deps.links,
    clock: deps.clock ?? systemClock,
  });

  addPresenceCommands(bot, {
    client: deps.client,
    links: deps.links,
    clock: deps.clock ?? systemClock,
  });

  // Any other text gets the help text. Photos, stickers, voice, video and documents get nothing,
  // linked chat or not: a group shares them all day, and a command in a caption is not a command.
  bot.on('message:text', (ctx) => {
    const until = awaitingCode.get(address(ctx));
    if (until === undefined) return help(ctx);
    awaitingCode.delete(address(ctx));
    if (until < (deps.clock ?? systemClock).now().getTime()) return help(ctx);
    return link(ctx, ctx.message.text.trim());
  });
  // A command that failed, most often because plastic-barrel could not be reached, still gets an
  // answer: silence reads as a bot that does not work.
  bot.catch(async (error) => {
    deps.onError?.(error);
    if (error.ctx.message === undefined) return;
    try {
      await error.ctx.reply(t(error.ctx).apiDown);
    } catch (replyError) {
      deps.onError?.(replyError);
    }
  });
  return bot;
}
