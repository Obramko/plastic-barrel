import {
  BUTTON_DATA,
  type ChannelLink,
  type ControlHost,
  languageOf,
  type PresenceNoted,
  pressOnMyWay,
  pressVisit,
  type QuestionSubject,
  statusReply,
  text,
  VISIT_DATA,
  visitAnswerOf,
} from '@plastic-barrel/channel-kit';
import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot, type Context } from 'grammy';
import { addClearButtons } from './clear-buttons.ts';
import { commandMenu, removeChatMenu, setChatMenu } from './commands.ts';
import type { LinkCache } from './links.ts';
import { addPasswordCommand } from './password-command.ts';
import { addPresenceCommands } from './presence-commands.ts';
import { addProposals, ProposalMessages } from './proposals.ts';
import { addQuestions, MessageSubjects } from './questions.ts';
import { addQuietCommand, ownAnswersRing, type QuietSends } from './quiet.ts';
import { type ChannelRecord, recording } from './record.ts';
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
  /** A picture from the farm's server, by its path, for answers that show one. */
  picture?: (path: string) => Promise<Uint8Array>;
  /** Where every press and every answer the bot sends is reported (notifications plan R2). */
  record?: ChannelRecord;
  /** What a message the bot sent is about, for a question in reply to it. */
  subjectAt?: (address: string, messageId: number) => QuestionSubject | null;
  /** The messages with what the farm proposed, shared with whoever keeps them up to date. */
  proposals?: ProposalMessages;
  /** How long to wait for more forwarded messages after one; a second by default. */
  forwardsSettleMs?: number;
  /** Called after someone answered the question until when, so its message is edited. */
  onShiftEndAnswer?: () => Promise<void> | void;
  /**
   * Called once a change of presence was written, with the group whose day thread button started
   * it, if any, so the head follows and the group hears of it.
   */
  onPresenceNoted?: (noted: PresenceNoted) => Promise<void> | void;
  /** Called after someone pressed **I'm going** or **Not going** in a group, for its day thread. */
  onGroupOnMyWay?: (
    group: ChannelLink,
    sender: ChannelLink,
    going: boolean,
  ) => Promise<void> | void;
  /**
   * Quiet hours (spec 4.8.3a): installed on the bot's API, so every message the bot sends to a
   * private chat in quiet hours goes out without a sound; without it, every message rings.
   */
  quiet?: QuietSends;
  onError?: (error: unknown) => void;
}

/**
 * Chat commands: /start, /start CODE (a deep link), /link CODE, /unlink, /status. Chats that are not
 * linked only ever get the help text, never anything about the farm. Messages without text, edited
 * messages and channel posts with media get no answer at all. A chat links as `private` or `group`
 * from its Telegram chat type.
 *
 * /password, which sends a one-time link for a new password, is in `password-command.ts`.
 *
 * Questions in plain words (/ask, a mention in a group, free text or a photo in a private chat) are in
 * `questions.ts`.
 *
 * What the farm proposes to someone who wrote a command in plain words is in `proposals.ts`. A
 * message a linked person forwards to a private chat is never a command, whatever it says.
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
  const textsOf = async (ctx: Context) => {
    const chat = await linkOf(ctx);
    return chat === null ? t(ctx) : text(chat.language);
  };
  // A linked chat already has its link, so its help lists what it can do there instead.
  const help = async (ctx: Context) => {
    const chat = await linkOf(ctx);
    if (chat === null) return ctx.reply(t(ctx).help);
    const commands = commandMenu(chat.language, chat.chatKind)
      .filter((entry) => entry.command !== 'link')
      .map((entry) => `/${entry.command} — ${entry.description}`);
    return ctx.reply(text(chat.language).helpLinked(commands));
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
    const texts = await textsOf(ctx);
    return ctx.reply(response.status === 400 ? texts.badCode : texts.apiDown);
  };

  // /link without a code asks for it; the next message in the chat is the code.
  const awaitingCode = new Map<string, number>();

  // Somebody else's words, before anything reads them as this person's. A chat without a link may
  // get its code forwarded.
  bot.on(['message:text', 'message:caption'], async (ctx, next) => {
    if (ctx.chat.type !== 'private' || ctx.message.forward_origin === undefined) return next();
    if (awaitingCode.has(address(ctx)) || (await linkOf(ctx)) === null) return next();
    return questions.forwarded(ctx);
  });

  // A deep link `https://t.me/<bot>?start=CODE` arrives as `/start CODE` (spec 4.8.4b), so a code
  // after /start links the chat exactly like /link CODE.
  bot.command('start', (ctx) => {
    const code = ctx.match.trim();
    return code === '' ? help(ctx) : link(ctx, code);
  });
  bot.command('help', help);

  bot.command('link', async (ctx) => {
    const code = ctx.match.trim();
    if (code !== '') return link(ctx, code);
    awaitingCode.set(address(ctx), (deps.clock ?? systemClock).now().getTime() + 10 * 60_000);
    return ctx.reply((await textsOf(ctx)).linkPrompt);
  });

  bot.command('unlink', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    const { response } = await deps.client.DELETE('/api/channel-links/{channel}/{address}', {
      params: { path: { channel: 'telegram', address: address(ctx) } },
    });
    deps.links.invalidate();
    // 404: the link was gone already, which is what the chat asked for.
    if (!response.ok && response.status !== 404) return ctx.reply(text(link.language).apiDown);
    await removeChatMenu(bot.api, address(ctx)).catch(menuFailed);
    return ctx.reply(text(link.language).unlinked);
  });

  // A linked chat is answered in the language of its link (spec 4.8.4a), not of the sender's app.
  bot.command('status', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    return ctx.reply(await statusReply(deps.client, link, deps.clock ?? systemClock));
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
    const going = ctx.match[1] === undefined;
    const result = await pressOnMyWay(
      deps.client,
      'telegram',
      chat,
      sender,
      going,
      ctx.match[2],
      deps.onError,
    );
    await ctx.answerCallbackQuery({ text: result.notice });
    if (!result.ok) return;
    await deps.onOnMyWayChange?.();
    if (chat.chatKind === 'group') await deps.onGroupOnMyWay?.(chat, sender, going);
  });

  // The answers under a visit message (notifications design 5.1, 5.3, plan R11).
  bot.callbackQuery(VISIT_DATA, async (ctx) => {
    const chat = await deps.links.get(address(ctx));
    const answer = visitAnswerOf(ctx.match[1] ?? '');
    if (chat === null || answer === null) return ctx.answerCallbackQuery();
    const sender =
      ctx.chat?.type === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null || sender.chatKind !== 'private') {
      return ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    const result = await pressVisit(
      deps.client,
      'telegram',
      chat,
      sender,
      answer,
      ctx.match[2] ?? '',
      deps.onError,
    );
    await ctx.answerCallbackQuery({ text: result.notice });
    if (result.ok) await deps.onOnMyWayChange?.();
  });

  const subjects = new MessageSubjects((...message) => deps.subjectAt?.(...message) ?? null);
  addClearButtons(bot, {
    subjects,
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
    links: deps.links,
    clock: deps.clock ?? systemClock,
    ...(deps.onShiftEndAnswer === undefined ? {} : { onAnswered: deps.onShiftEndAnswer }),
  });

  addQuietCommand(bot, {
    client: deps.client,
    links: deps.links,
    clock: deps.clock ?? systemClock,
  });

  addPasswordCommand(bot, {
    client: deps.client,
    links: deps.links,
  });

  addPresenceCommands(bot, {
    client: deps.client,
    links: deps.links,
    clock: deps.clock ?? systemClock,
    ...(deps.onPresenceNoted === undefined ? {} : { onNoted: deps.onPresenceNoted }),
  });

  const proposals =
    deps.proposals ??
    new ProposalMessages({
      client: deps.client,
      links: deps.links,
      clock: deps.clock ?? systemClock,
      api: () => bot.api,
      ...(deps.record === undefined ? {} : { record: deps.record }),
      ...(deps.onError === undefined ? {} : { onError: deps.onError }),
    });
  addProposals(bot, { links: deps.links, proposals, onError: deps.onError });

  const questions = addQuestions(bot, {
    client: deps.client,
    links: deps.links,
    clock: deps.clock ?? systemClock,
    help,
    fileUrl: (path) =>
      `${deps.apiRoot ?? 'https://api.telegram.org'}/file/bot${deps.token}/${path}`,
    subjects,
    proposals,
    forwardsSettleMs: deps.forwardsSettleMs,
    ...(deps.picture === undefined ? {} : { picture: deps.picture }),
    ...(deps.webUrl === undefined ? {} : { webUrl: deps.webUrl }),
    ...(deps.onError === undefined ? {} : { onError: deps.onError }),
  });

  // Any other text is a question, or gets the help text in a private chat; people in a group talk to
  // each other, so there only a mention of the bot is for it. Stickers, voice, video and documents get
  // nothing, linked chat or not, and photos only what `questions.ts` says: a group shares them all day.
  bot.on('message:text', (ctx) => {
    const until = awaitingCode.get(address(ctx));
    if (until === undefined) return questions.typed(ctx);
    awaitingCode.delete(address(ctx));
    if (until < (deps.clock ?? systemClock).now().getTime()) return questions.typed(ctx);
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
