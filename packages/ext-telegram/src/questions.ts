import {
  ASK_STOP_DATA,
  type ChannelLink,
  type ChatAnswer,
  looksLikeQuestion,
  type QuestionSubject,
  questionReply,
  questionText,
  text,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { type Bot, type Context, type Filter, InputFile } from 'grammy';
import type { MessageEntity, PhotoSize } from 'grammy/types';
import type { LinkCache } from './links.ts';

/** Telegram shows "typing…" for five seconds or until a message arrives. */
const TYPING_MS = 5_000;
/** The longest side of a photo that goes to an AI; Telegram keeps each photo in several sizes. */
const PHOTO_SIDE = 1568;
/** How long a photo may take to come from Telegram. */
const DOWNLOAD_MS = 20_000;
/** How many of its own answers the bot remembers, for a reply that asks on about the same thing. */
const ANSWERS_KEPT = 200;

export interface QuestionDeps {
  client: ReturnType<typeof createPlasticBarrelClient>;
  links: LinkCache;
  clock: Clock;
  /** Says what the bot does, to a chat that is not linked and to text that is no question. */
  help: (ctx: Context) => Promise<unknown>;
  /** What the bot's messages are about, for a question in reply to one. */
  subjects: MessageSubjects;
  /** The address of a file at Telegram, by the path `getFile` gives. */
  fileUrl: (path: string) => string;
  /** A picture from the farm's server, by its path; without it none is sent. */
  picture?: (path: string) => Promise<Uint8Array>;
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

/** What the messages of the bot are about: those of the notifier, and the bot's own answers. */
export class MessageSubjects {
  readonly #notified: (address: string, messageId: number) => QuestionSubject | null;
  readonly #answers = new Map<string, QuestionSubject>();

  constructor(notified: (address: string, messageId: number) => QuestionSubject | null) {
    this.#notified = notified;
  }

  at(address: string, messageId: number): QuestionSubject | null {
    return (
      this.#notified(address, messageId) ?? this.#answers.get(`${address}/${messageId}`) ?? null
    );
  }

  /** The bot answered with message `messageId`, about `subject`. */
  answered(address: string, messageId: number, subject: QuestionSubject): void {
    this.#answers.set(`${address}/${messageId}`, subject);
    const [oldest] = this.#answers.keys();
    if (this.#answers.size > ANSWERS_KEPT && oldest !== undefined) this.#answers.delete(oldest);
  }
}

/** The question of a caption that starts with `/ask`, or null when it does not or names another bot. */
function askedInCaption(caption: string, username: string): string | null {
  const found = /^\/ask(?:@(\w+))?(?:\s+|$)/i.exec(caption);
  if (found === null) return null;
  if (found[1] !== undefined && found[1].toLowerCase() !== username.toLowerCase()) return null;
  return caption.slice(found[0].length).trim();
}

/** The largest size of a photo within what an AI reads, else the smallest. */
function fittingSize(sizes: readonly PhotoSize[]): PhotoSize | undefined {
  const side = ({ width, height }: PhotoSize) => Math.max(width, height);
  const bySide = [...sizes].sort((a, b) => side(a) - side(b));
  return bySide.findLast((size) => side(size) <= PHOTO_SIDE) ?? bySide[0];
}

/** The marks of an answer as the Bot API takes them, so that nothing in the text needs escaping. */
function entitiesOf({ marks }: ChatAnswer): MessageEntity[] {
  return marks.map(({ offset, length, ...mark }) =>
    mark.kind === 'bold'
      ? { type: 'bold', offset, length }
      : { type: 'text_link', offset, length, url: mark.url },
  );
}

type Asking = Filter<Context, 'message'>;

/** What goes to the farm: the question, what it is about, and how to get its photo. */
interface Question {
  text: string;
  subject: QuestionSubject | null;
  photo?: () => Promise<Uint8Array>;
  /** Said before the answer. */
  opening?: string;
}

/**
 * Questions in plain words (ask-the-farm spec): `/ask` anywhere, text in a private chat, and a
 * mention of the bot in a group. A photo with a question as its caption is one in a private chat, in
 * a group only with `/ask`. A question in reply to a message about a printer is about that printer.
 * "Explain" under a stop the farm has no text for asks why it stopped. The farm answers as the person
 * who asks. Updates are handled in turn and an answer may take a minute, so the handlers leave the
 * question running and return.
 */
export function addQuestions(
  bot: Bot,
  deps: QuestionDeps,
): { typed: (ctx: Filter<Context, 'message:text'>) => Promise<unknown> } {
  /** Asks the farm while the chat shows "typing…"; null when questions are switched off. */
  const answerTo = async (
    ctx: Context,
    chat: ChannelLink,
    sender: ChannelLink,
    question: Question,
  ): Promise<ChatAnswer | string | null> => {
    const typing = () => void ctx.replyWithChatAction('typing').catch(() => {});
    typing();
    const timer = setInterval(typing, TYPING_MS);
    timer.unref();
    try {
      const photo = await question.photo?.().catch((error: unknown) => {
        deps.onError?.(error);
        return null;
      });
      if (photo === null) return questionText(chat.language).photoUnreadable;
      return await questionReply(deps.client, {
        channel: 'telegram',
        chat,
        sender,
        question: question.text,
        subject: question.subject,
        now: deps.clock.now(),
        opening: question.opening,
        ...(photo === undefined ? {} : { photo }),
        ...(deps.webUrl === undefined ? {} : { webUrl: deps.webUrl }),
      });
    } catch (error) {
      deps.onError?.(error);
      return text(chat.language).apiDown;
    } finally {
      clearInterval(timer);
    }
  };

  /** Says it under message `under`, and remembers what it was about. */
  const say = async (
    ctx: Context,
    under: number | undefined,
    said: ChatAnswer | string,
    subject: QuestionSubject | null = null,
  ) => {
    const answer =
      typeof said === 'string' ? { text: said, marks: [], pictures: [], cameras: [] } : said;
    const about = (sent: { chat: { id: number }; message_id: number }) => {
      if (subject !== null) deps.subjects.answered(String(sent.chat.id), sent.message_id, subject);
    };
    const underIt =
      under === undefined
        ? {}
        : { reply_parameters: { message_id: under, allow_sending_without_reply: true } };
    // An answer may be only what a camera saw; its first photo is then the reply.
    let isFirst = answer.text === '';
    if (!isFirst) {
      const sent = await ctx.reply(answer.text, {
        entities: entitiesOf(answer),
        ...underIt,
        link_preview_options: { is_disabled: true },
      });
      about(sent);
    }
    for (const { photo, caption, failed } of answer.cameras) {
      const look = isFirst ? underIt : { disable_notification: true };
      isFirst = false;
      try {
        const file = new InputFile(photo, 'picture.jpg');
        about(await ctx.replyWithPhoto(file, { caption, ...look }));
      } catch (error) {
        deps.onError?.(error);
        about(await ctx.reply(failed, look));
      }
    }
    for (const { path, alt } of answer.pictures) {
      if (deps.picture === undefined) return;
      try {
        const file = new InputFile(await deps.picture(path), 'picture.png');
        about(await ctx.replyWithPhoto(file, { caption: alt, disable_notification: true }));
      } catch (error) {
        // The answer is there without it.
        deps.onError?.(error);
      }
    }
  };
  const reply = (ctx: Asking, said: ChatAnswer | string, subject: QuestionSubject | null = null) =>
    say(ctx, ctx.message.message_id, said, subject);

  /** What the message this one replies to is about, when the bot sent it. */
  const subjectOf = (ctx: Asking): QuestionSubject | null => {
    const to = ctx.message.reply_to_message?.message_id;
    return to === undefined ? null : deps.subjects.at(String(ctx.chat.id), to);
  };

  const ask = async (
    ctx: Asking,
    said: string,
    off: (chat: ChannelLink) => Promise<unknown>,
    photo?: () => Promise<Uint8Array>,
  ): Promise<unknown> => {
    const chat = await deps.links.get(String(ctx.chat.id));
    if (chat === null) return deps.help(ctx);
    const texts = questionText(chat.language);
    if (said === '')
      return ctx.reply(photo === undefined ? texts.howToAsk : texts.photoNeedsQuestion);
    const sender =
      ctx.chat.type === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null) return reply(ctx, texts.linkToAsk);
    const subject = subjectOf(ctx);
    const question = { text: said, subject, ...(photo === undefined ? {} : { photo }) };
    void answerTo(ctx, chat, sender, question)
      .then((answer) => (answer === null ? off(chat) : reply(ctx, answer, subject)))
      .catch((error: unknown) => deps.onError?.(error));
    return undefined;
  };

  /** Someone who asked the bot by name reads that questions are off. */
  const sayOff = (ctx: Asking) => (chat: ChannelLink) =>
    reply(ctx, questionText(chat.language).questionsOff);

  /** The photo from Telegram, in the size an AI reads. */
  const download = async (ctx: Context, sizes: readonly PhotoSize[]): Promise<Uint8Array> => {
    const { file_path: path } = await ctx.api.getFile(fittingSize(sizes)?.file_id ?? '');
    if (path === undefined) throw new Error('Telegram gave no file for a photo');
    const response = await fetch(deps.fileUrl(path), { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!response.ok) throw new Error(`Telegram answered ${response.status} for a photo`);
    return new Uint8Array(await response.arrayBuffer());
  };

  bot.on('message:text').command('ask', (ctx) => ask(ctx, ctx.match.trim(), sayOff(ctx)));

  // In a group people share photos with each other; only `/ask` in the caption makes one a question.
  bot.on('message:photo', async (ctx) => {
    const { photo, caption = '', media_group_id: album } = ctx.message;
    const command = askedInCaption(caption, ctx.me.username);
    // Another command in a caption is none, as it always was.
    if (command === null && (ctx.chat.type !== 'private' || caption.startsWith('/'))) return;
    // An album comes as a message for each photo, its caption on one of them.
    if (caption === '' && album !== undefined) return;
    const chat = await deps.links.get(String(ctx.chat.id));
    if (chat === null) return;
    const question = command ?? caption.trim();
    const { data } = await deps.client.GET('/api/questions');
    if (data?.farm === null && data.docs === null) {
      // A farm without questions leaves a bare photo alone.
      if (question !== '' || command !== null) await sayOff(ctx)(chat);
      return;
    }
    await ask(ctx, question, sayOff(ctx), () => download(ctx, photo));
  });

  /** The stops being asked about, by who pressed under which message: a second press asks nothing. */
  const waiting = new Set<string>();

  bot.callbackQuery(ASK_STOP_DATA, async (ctx) => {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) return ctx.answerCallbackQuery();
    const sender =
      ctx.chat?.type === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null) {
      return ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    // The answer may take a minute, longer than Telegram waits for a press.
    await ctx.answerCallbackQuery();
    const texts = questionText(chat.language);
    const subject = { type: 'printer' as const, id: ctx.match[1] as string };
    const under = ctx.callbackQuery.message?.message_id;
    const press = `${chat.address}/${under}/${ctx.from.id}/${subject.id}`;
    if (waiting.has(press)) return undefined;
    waiting.add(press);
    void answerTo(ctx, chat, sender, {
      text: texts.whyStopped,
      subject,
      opening: texts.stopAsked,
    })
      .then((answer) => say(ctx, under, answer ?? texts.questionsOff, subject))
      .catch((error: unknown) => deps.onError?.(error))
      .finally(() => waiting.delete(press));
    return undefined;
  });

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
