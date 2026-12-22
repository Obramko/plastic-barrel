import { localDate } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { type ChannelLink, pressParams } from './links.ts';
import { type Language, questionText } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The longest question the farm takes. */
const QUESTION_MAX = 1000;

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
  options: { webUrl?: string; now: Date },
): string | null {
  const t = questionText(chat.language);
  const { webUrl } = options;
  const lines = answer.pages.map(({ title, path }) =>
    webUrl === undefined ? title : `${title}: ${webUrl}${path}`,
  );
  switch (answer.outcome) {
    case 'answered': {
      const advice = answer.advice === null ? [] : [`${t.advice}\n${answer.advice}`];
      const said = [answer.answer, lines.join('\n')].filter((part) => part !== null && part !== '');
      return [said.join('\n'), ...advice].filter((part) => part !== '').join('\n\n');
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
    webUrl?: string;
    now: Date;
  },
): Promise<string | null> {
  const { channel, chat, sender, question, now, webUrl } = input;
  const t = questionText(chat.language);
  if (question.length > QUESTION_MAX) return t.tooLong;
  const { data, response } = await client.POST('/api/channel-links/{channel}/{address}/questions', {
    params: pressParams(channel, chat, sender, {}),
    body: { question },
  });
  if (data !== undefined) {
    return questionAnswerText(data, chat, { now, ...(webUrl === undefined ? {} : { webUrl }) });
  }
  if (response.status === 403) return t.mayNotAsk;
  if (response.status === 404) return t.linkToAsk;
  throw new Error(`The farm answered a question with ${response.status}`);
}
