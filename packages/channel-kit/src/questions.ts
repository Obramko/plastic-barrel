import { type AnswerPart, type AnswerPicture, localDate, textLines } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { type ChannelLink, pressParams } from './links.ts';
import { type Language, questionText } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The longest question the farm takes. */
const QUESTION_MAX = 1000;

/** The printer or the print a question is about. */
export type QuestionSubject = NonNullable<
  NonNullable<
    paths['/api/questions']['post']['requestBody']
  >['content']['application/json']['subject']
>;

/** What the farm says to a question (`POST /api/questions`). */
export type QuestionAnswer =
  paths['/api/questions']['post']['responses'][200]['content']['application/json'];

/**
 * Whether a message in a private chat is a question rather than a thank-you: two words or more, or a
 * question mark. A command is never one.
 */
export function looksLikeQuestion(text: string): boolean {
  const words = text.trim().split(/\s+/);
  if (text.trim().startsWith('/')) return false;
  return words.length > 1 || (text.includes('?') && /\p{L}/u.test(text));
}

/** Whether the farm answers questions about its printers now. */
export function asksAiOf(client: Client): () => Promise<boolean> {
  return async () => {
    const { data, response } = await client.GET('/api/questions');
    if (data === undefined) throw new Error(`GET /api/questions answered ${response.status}`);
    return data.farm !== null;
  };
}

/** The time in the chat's zone, with the date when it is not today. */
function retryTime(at: Date, now: Date, chat: { language: Language; timeZone: string }): string {
  const { timeZone } = chat;
  const today = localDate(at, timeZone) === localDate(now, timeZone);
  return new Intl.DateTimeFormat(chat.language === 'uk' ? 'uk-UA' : 'en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    ...(today ? {} : { day: '2-digit', month: '2-digit' }),
  }).format(at);
}

/** Words of a message that look different. Offsets are in UTF-16 code units, as in JavaScript. */
export type ChatMark = { offset: number; length: number } & (
  | { kind: 'bold' }
  | { kind: 'link'; url: string }
);

/** What the farm says in a chat. The text alone says it all; a chat shows what it can of the rest. */
export interface ChatAnswer {
  text: string;
  marks: ChatMark[];
  /** Screenshots of the documentation, by their path on the farm's server. */
  pictures: AnswerPicture[];
}

const plain = (text: string): ChatAnswer => ({ text, marks: [], pictures: [] });

/** A message built piece by piece with its marks. */
class Message implements ChatAnswer {
  text = '';
  readonly marks: ChatMark[] = [];
  readonly pictures: AnswerPicture[] = [];
  readonly #webUrl: string | null;
  /** A chat makes no link of an address without a dot in its host, such as `http://farm`. */
  readonly #links: boolean;

  constructor(webUrl: string | undefined) {
    this.#webUrl = webUrl ?? null;
    this.#links = webUrl !== undefined && new URL(webUrl).hostname.includes('.');
  }

  add(text: string, look: { bold?: boolean; path?: string | null } = {}): this {
    const at = { offset: this.text.length, length: text.length };
    if (look.bold === true) this.marks.push({ ...at, kind: 'bold' });
    if (this.#links && look.path != null) {
      this.marks.push({ ...at, kind: 'link', url: `${this.#webUrl}${look.path}` });
    }
    this.text += text;
    return this;
  }

  /** Starts a new line, or leaves one empty; nothing at the start of the message. */
  line(empty = false): this {
    return this.text === '' ? this : this.add(empty ? '\n\n' : '\n');
  }

  answer(parts: readonly AnswerPart[]): this {
    for (const { before, line } of textLines(parts)) {
      this.add(before);
      for (const { text, bold, path } of line.spans) {
        this.add(text, { bold: bold || line.kind === 'heading', path });
      }
    }
    for (const part of parts) if (part.kind === 'picture') this.pictures.push(part.picture);
    return this;
  }

  /** A page by its title, with the address beside it where a chat makes no link of it. */
  page(title: string, path: string): this {
    this.line().add(title, { path });
    return this.#links || this.#webUrl === null ? this : this.add(`: ${this.#webUrl}${path}`);
  }
}

/** An answer as a chat shows it, or null when questions are switched off. */
export function answerInChat(
  answer: QuestionAnswer,
  chat: { language: Language; timeZone: string },
  options: {
    webUrl?: string;
    now: Date;
    onSubject?: boolean;
    /** Said before an answer, and not before a refusal or a failure. */
    opening?: string | undefined;
  },
): ChatAnswer | null {
  const t = questionText(chat.language);
  const message = new Message(options.webUrl);
  switch (answer.outcome) {
    case 'answered': {
      const label = options.onSubject === true ? t.adviceOnSubject : t.advice;
      message.add(options.opening ?? '');
      if (answer.answer !== null) message.line(true).answer(answer.answerParts);
      for (const { title, path } of answer.pages) message.page(title, path);
      if (answer.advice !== null) {
        message.line(true).add(label).line().answer(answer.adviceParts);
      }
      return message;
    }
    case 'unknown':
      return plain(t.unknown);
    case 'off_topic':
      return plain(t.offTopic);
    case 'farm_off':
      return plain(t.farmOff);
    case 'secret':
      return plain(t.secret);
    case 'docs_off': {
      message.add(t.docsOff);
      for (const { title, path } of answer.pages) message.page(title, path);
      return answer.pages.length > 0
        ? message
        : message.page(t.documentation, chat.language === 'uk' ? '/docs/uk/' : '/docs/');
    }
    case 'limit':
      return plain(t.limit(retryTime(new Date(answer.retryAt ?? options.now), options.now, chat)));
    case 'failed':
      return plain(t.failed(answer.reason ?? 'unreachable'));
    case 'not_used':
      return null;
  }
}

/**
 * Asks the farm for the person who wrote the question and says its answer in the chat's language;
 * null when questions are switched off. Throws when the farm did not answer.
 */
export async function questionReply(
  client: Client,
  input: {
    channel: string;
    chat: ChannelLink;
    sender: ChannelLink;
    question: string;
    /** What the message the person answered or pressed is about. */
    subject?: QuestionSubject | null;
    /** A JPEG that goes with the question. */
    photo?: Uint8Array;
    /** Said before an answer about the subject. */
    opening?: string | undefined;
    webUrl?: string;
    now: Date;
  },
): Promise<ChatAnswer | null> {
  const { channel, chat, sender, question, now, webUrl, photo } = input;
  const subject = input.subject ?? null;
  const t = questionText(chat.language);
  if (question.length > QUESTION_MAX) return plain(t.tooLong);
  const { data, error, response } = await client.POST(
    '/api/channel-links/{channel}/{address}/questions',
    {
      params: pressParams(channel, chat, sender, {}),
      body: {
        question,
        ...(subject === null ? {} : { subject }),
        ...(photo === undefined ? {} : { photo: Buffer.from(photo).toString('base64') }),
      },
    },
  );
  if (data?.outcome === 'farm_off' && subject !== null && photo === undefined) {
    // Only the farm's data has a subject; how to use the manager is answered without one.
    return questionReply(client, { ...input, subject: null, opening: undefined });
  }
  if (data !== undefined) {
    return answerInChat(data, chat, {
      now,
      onSubject: subject !== null,
      opening: input.opening,
      ...(webUrl === undefined ? {} : { webUrl }),
    });
  }
  if (response.status === 413) return plain(t.photoUnreadable);
  switch (error?.code) {
    case 'photos_not_allowed':
      return plain(t.photosOff);
    case 'photos_not_supported':
      return plain(t.photosNotTaken);
    case 'photo_not_jpeg':
      return plain(t.photoUnreadable);
    case 'subject_not_found':
      return plain(t.subjectGone);
  }
  if (response.status === 403) return plain(t.mayNotAsk);
  if (response.status === 404) return plain(t.linkToAsk);
  throw new Error(`The farm answered a question with ${response.status}`);
}
