import { localDate } from '@plastic-barrel/core';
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

/** The words of an answer in a chat, or null when questions are switched off. */
export function questionAnswerText(
  answer: QuestionAnswer,
  chat: { language: Language; timeZone: string },
  options: {
    webUrl?: string;
    now: Date;
    onSubject?: boolean;
    /** Said before an answer, and not before a refusal or a failure. */
    opening?: string | undefined;
  },
): string | null {
  const t = questionText(chat.language);
  const { webUrl } = options;
  const lines = answer.pages.map(({ title, path }) =>
    webUrl === undefined ? title : `${title}: ${webUrl}${path}`,
  );
  switch (answer.outcome) {
    case 'answered': {
      const label = options.onSubject === true ? t.adviceOnSubject : t.advice;
      const advice = answer.advice === null ? [] : [`${label}\n${answer.advice}`];
      const said = [answer.answer, lines.join('\n')].filter((part) => part !== null && part !== '');
      return [options.opening ?? '', said.join('\n'), ...advice]
        .filter((part) => part !== '')
        .join('\n\n');
    }
    case 'unknown':
      return t.unknown;
    case 'off_topic':
      return t.offTopic;
    case 'farm_off':
      return t.farmOff;
    case 'secret':
      return t.secret;
    case 'docs_off': {
      const docs = chat.language === 'uk' ? '/docs/uk/' : '/docs/';
      const whole = webUrl === undefined ? t.documentation : `${t.documentation}: ${webUrl}${docs}`;
      return [t.docsOff, ...(lines.length === 0 ? [whole] : lines)].join('\n');
    }
    case 'limit':
      return t.limit(retryTime(new Date(answer.retryAt ?? options.now), options.now, chat));
    case 'failed':
      return t.failed(answer.reason ?? 'unreachable');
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
): Promise<string | null> {
  const { channel, chat, sender, question, now, webUrl, photo } = input;
  const subject = input.subject ?? null;
  const t = questionText(chat.language);
  if (question.length > QUESTION_MAX) return t.tooLong;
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
    return questionAnswerText(data, chat, {
      now,
      onSubject: subject !== null,
      opening: input.opening,
      ...(webUrl === undefined ? {} : { webUrl }),
    });
  }
  if (response.status === 413) return t.photoUnreadable;
  switch (error?.code) {
    case 'photos_not_allowed':
      return t.photosOff;
    case 'photos_not_supported':
      return t.photosNotTaken;
    case 'photo_not_jpeg':
      return t.photoUnreadable;
    case 'subject_not_found':
      return t.subjectGone;
  }
  if (response.status === 403) return t.mayNotAsk;
  if (response.status === 404) return t.linkToAsk;
  throw new Error(`The farm answered a question with ${response.status}`);
}
