import {
  type ChannelLink,
  looksLikeQuestion,
  questionReply,
  questionText,
  text,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context, Filter } from 'grammy';
import type { LinkCache } from './links.ts';

/** Telegram shows "typing…" for five seconds or until a message arrives. */
const TYPING_MS = 5_000;

export interface QuestionDeps {
  client: ReturnType<typeof createPlasticBarrelClient>;
  links: LinkCache;
  clock: Clock;
  /** Says what the bot does, to a chat that is not linked and to text that is no question. */
  help: (ctx: Context) => Promise<unknown>;
  /** The web app's address, for links to the documentation; none without it. */
  webUrl?: string;
  onError?: (error: unknown) => void;
}

/** The text without the bot's name, or null when nobody named the bot in it. */
function withoutMention(ctx: Filter<Context, 'message:text'>): string | null {
  const { text: said, entities = [] } = ctx.message;
  const named = entities.filter(({ type, offset, length, ...entity }) =>
    type === 'text_mention'
      ? 'user' in entity && entity.user.id === ctx.me.id
      : type === 'mention' &&
        said.slice(offset, offset + length).toLowerCase() === `@${ctx.me.username.toLowerCase()}`,
  );
  if (named.length === 0) return null;
  return named
    .reduceRight(
      (rest, { offset, length }) => rest.slice(0, offset) + rest.slice(offset + length),
      said,
    )
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;]+/, '')
    .trim();
}

/**
 * Questions in plain words (ask-the-farm spec): `/ask` anywhere, text in a private chat, and a
 * mention of the bot in a group. The farm answers as the person who asks. Updates are handled in
 * turn and an answer may take a minute, so the handlers leave the question running and return.
 */
export function addQuestions(
  bot: Bot,
  deps: QuestionDeps,
): { typed: (ctx: Filter<Context, 'message:text'>) => Promise<unknown> } {
  const answer = async (
    ctx: Filter<Context, 'message:text'>,
    chat: ChannelLink,
    sender: ChannelLink,
    question: string,
    off: () => Promise<unknown>,
  ): Promise<void> => {
    const typing = () => void ctx.replyWithChatAction('typing').catch(() => {});
    typing();
    const timer = setInterval(typing, TYPING_MS);
    timer.unref();
    const said = await questionReply(deps.client, {
      channel: 'telegram',
      chat,
      sender,
      question,
      now: deps.clock.now(),
      ...(deps.webUrl === undefined ? {} : { webUrl: deps.webUrl }),
    })
      .catch((error: unknown) => {
        deps.onError?.(error);
        return text(chat.language).apiDown;
      })
      .finally(() => clearInterval(timer));
    await (said === null ? off() : reply(ctx, said));
  };

  const reply = (ctx: Filter<Context, 'message:text'>, said: string) =>
    ctx.reply(said, {
      reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
    });

  const ask = async (
    ctx: Filter<Context, 'message:text'>,
    question: string,
    off: (chat: ChannelLink) => Promise<unknown>,
  ): Promise<unknown> => {
    const chat = await deps.links.get(String(ctx.chat.id));
    if (chat === null) return deps.help(ctx);
    const texts = questionText(chat.language);
    if (question === '') return ctx.reply(texts.howToAsk);
    const sender =
      ctx.chat.type === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null) return reply(ctx, texts.linkToAsk);
    void answer(ctx, chat, sender, question, () => off(chat)).catch((error: unknown) =>
      deps.onError?.(error),
    );
    return undefined;
  };

  /** Someone who asked the bot by name reads that questions are off. */
  const sayOff = (ctx: Filter<Context, 'message:text'>) => (chat: ChannelLink) =>
    reply(ctx, questionText(chat.language).questionsOff);

  bot.on('message:text').command('ask', (ctx) => ask(ctx, ctx.match.trim(), sayOff(ctx)));

  return {
    typed: async (ctx) => {
      if (ctx.chat.type !== 'private') {
        const question = withoutMention(ctx);
        return question === null ? undefined : ask(ctx, question, sayOff(ctx));
      }
      const said = ctx.message.text.trim();
      return looksLikeQuestion(said) ? ask(ctx, said, () => deps.help(ctx)) : deps.help(ctx);
    },
  };
}
