import { describe, expect, it } from 'vitest';
import { looksLikeQuestion, type QuestionAnswer, questionAnswerText } from './questions.ts';

const NOW = new Date('2026-12-22T12:40:00Z');
const answer = (over: Partial<QuestionAnswer>): QuestionAnswer => ({
  outcome: 'answered',
  answer: null,
  advice: null,
  pages: [],
  retryAt: null,
  reason: null,
  ...over,
});
const page = {
  title: 'Connect Spoolman',
  heading: '2. Add Spoolman to the farm',
  path: '/docs/getting-started/spoolman#add',
};
const said = (over: Partial<QuestionAnswer>, language: 'en' | 'uk' = 'en', webUrl?: string) =>
  questionAnswerText(
    answer(over),
    { language, timeZone: 'UTC' },
    {
      now: NOW,
      ...(webUrl === undefined ? {} : { webUrl }),
    },
  );

describe('questionAnswerText', () => {
  it('gives the answer with its pages, and their address when the farm has one', () => {
    const over = { answer: 'Press Add Spoolman.', pages: [page] };
    expect(said(over, 'en', 'https://farm.example')).toBe(
      'Press Add Spoolman.\nConnect Spoolman: https://farm.example/docs/getting-started/spoolman#add',
    );
    expect(said(over)).toBe('Press Add Spoolman.\nConnect Spoolman');
  });

  it('keeps general advice apart from the answer', () => {
    expect(said({ answer: 'Luna prints PETG.', advice: 'Dry it first.' })).toBe(
      'Luna prints PETG.\n\nGeneral advice from the AI, not from your farm’s data:\nDry it first.',
    );
    expect(said({ advice: 'Висушіть котушку.' }, 'uk')).toBe(
      'Загальна порада від ШІ, не з даних вашої ферми:\nВисушіть котушку.',
    );
  });

  it('has a sentence of the farm for every other outcome', () => {
    expect(said({ outcome: 'off_topic' })).toBe(
      'I only answer questions about the farm, 3D printing and how to use the manager.',
    );
    expect(said({ outcome: 'off_topic' }, 'uk')).toMatch(/^Я відповідаю лише/);
    expect(said({ outcome: 'unknown' })).toBe('I don’t know that. /status shows the printers.');
    expect(said({ outcome: 'unknown' }, 'uk')).toMatch(/^Цього я не знаю/);
    expect(said({ outcome: 'farm_off' })).toMatch(/^Questions about the farm are switched off/);
    expect(said({ outcome: 'farm_off' }, 'uk')).toMatch(/^Запитання про ферму тут вимкнено/);
    expect(said({ outcome: 'secret' })).toMatch(/^Your message holds a password link or a token/);
    expect(said({ outcome: 'secret' }, 'uk')).toMatch(/^У вашому повідомленні є посилання/);
    expect(said({ outcome: 'failed', reason: 'rate_limited' })).toBe(
      'The AI did not answer (too many requests). Try again later.',
    );
    expect(said({ outcome: 'failed', reason: 'timeout' }, 'uk')).toMatch(/^ШІ не відповів/);
    expect(said({ outcome: 'not_used' })).toBeNull();
  });

  it('points to the documentation when it answers no how-to questions', () => {
    expect(said({ outcome: 'docs_off', pages: [page] }, 'en', 'https://farm.example')).toBe(
      'How to do that is in the documentation:\nConnect Spoolman: https://farm.example/docs/getting-started/spoolman#add',
    );
    expect(said({ outcome: 'docs_off' }, 'uk', 'https://farm.example')).toBe(
      'Як це зробити, написано в документації:\nДокументація: https://farm.example/docs/uk/',
    );
  });

  it('says when to ask again, in the chat’s time zone, with the date when it is another day', () => {
    const limit = (retryAt: string, timeZone: string) =>
      questionAnswerText(
        answer({ outcome: 'limit', retryAt }),
        { language: 'en', timeZone },
        { now: NOW },
      );
    expect(limit('2026-12-22T13:20:00Z', 'Europe/London')).toBe(
      'Enough questions for now. Ask again after 13:20.',
    );
    expect(limit('2026-12-22T13:20:00Z', 'America/New_York')).toMatch(/after 08:20\.$/);
    expect(limit('2026-12-23T07:05:00Z', 'UTC')).toMatch(/after 23\/12, 07:05\.$/);
  });
});

describe('looksLikeQuestion', () => {
  it('takes two words or a question mark, not thanks or a command', () => {
    for (const text of ['what is free', 'вільні?', 'Luna?']) {
      expect(looksLikeQuestion(text), text).toBe(true);
    }
    for (const text of ['дякую', 'ok', '👍', '?', '???', '/dance now', '  ']) {
      expect(looksLikeQuestion(text), text).toBe(false);
    }
  });
});
