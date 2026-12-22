import { describe, expect, it } from 'vitest';
import { answerInChat, looksLikeQuestion, type QuestionAnswer } from './questions.ts';

const NOW = new Date('2026-12-22T12:40:00Z');
type Parts = QuestionAnswer['answerParts'];
const plain = (text: string | null | undefined): Parts =>
  text == null ? [] : [{ kind: 'paragraph', spans: [{ text, bold: false, path: null }] }];
const answer = (over: Partial<QuestionAnswer>): QuestionAnswer => ({
  outcome: 'answered',
  answer: null,
  answerParts: plain(over.answer),
  advice: null,
  adviceParts: plain(over.advice),
  cameras: [],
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
const inChat = (over: Partial<QuestionAnswer>, language: 'en' | 'uk' = 'en', webUrl?: string) =>
  answerInChat(
    answer(over),
    { language, timeZone: 'UTC' },
    {
      now: NOW,
      ...(webUrl === undefined ? {} : { webUrl }),
    },
  );

const said = (...of: Parameters<typeof inChat>) => inChat(...of)?.text ?? null;

describe('answerInChat', () => {
  it('marks bold words, headings and links, and brings the pictures', () => {
    const picture = { path: '/docs/assets/wand.png', alt: 'A wand', width: 3, height: 2 };
    const answerParts: Parts = [
      { kind: 'heading', spans: [{ text: 'Load 🧶', bold: false, path: null }] },
      {
        kind: 'step',
        number: 1,
        spans: [
          { text: 'Open the ', bold: false, path: null },
          { text: 'page', bold: true, path: '/filaments' },
        ],
      },
      { kind: 'picture', picture },
      { kind: 'step', number: 2, spans: [{ text: '<b>Wait*', bold: false, path: null }] },
    ];
    const over = { answer: 'As text.', answerParts, pages: [page] };
    const made = inChat(over, 'en', 'https://farm.example');
    expect(made?.text).toBe('Load 🧶\n1. Open the page\n2. <b>Wait*\nConnect Spoolman');
    expect(
      made?.marks.map(({ offset, length, ...mark }) => [
        made.text.slice(offset, offset + length),
        mark,
      ]),
    ).toEqual([
      ['Load 🧶', { kind: 'bold' }],
      ['page', { kind: 'bold' }],
      ['page', { kind: 'link', url: 'https://farm.example/filaments' }],
      ['Connect Spoolman', { kind: 'link', url: `https://farm.example${page.path}` }],
    ]);
    expect(made?.pictures).toEqual([picture]);
    // A chat makes no link of this one, so the page's address is written out.
    const local = inChat(over, 'en', 'http://farm');
    expect(local?.text).toMatch(/\nConnect Spoolman: http:\/\/farm\/docs\//);
    expect(local?.marks.map(({ kind }) => kind)).toEqual(['bold', 'bold']);
  });

  it('names the pages of the answer also when the farm has no address', () => {
    expect(said({ answer: 'Press Add Spoolman.', pages: [page] })).toBe(
      'Press Add Spoolman.\nConnect Spoolman',
    );
  });

  it('keeps general advice apart from the answer', () => {
    expect(said({ answer: 'Luna prints PETG.', advice: 'Dry it first.' })).toBe(
      'Luna prints PETG.\n\nGeneral advice from the AI, not from your farm’s data:\nDry it first.',
    );
    expect(said({ advice: 'Висушіть котушку.' }, 'uk')).toBe(
      'Загальна порада від ШІ, не з даних вашої ферми:\nВисушіть котушку.',
    );
  });

  const seen = {
    printer: 'Luna',
    image: `data:image/jpeg;base64,${Buffer.from('a cat').toString('base64')}`,
    width: 4,
    height: 3,
    takenAt: '2026-12-22T12:39:50Z',
    failure: null,
  };
  const unseen = { ...seen, image: null, width: null, height: null, takenAt: null };

  it('brings what a camera saw, and says whose it is and when it was taken', () => {
    const made = inChat({ answer: 'Luna is free.', cameras: [seen] });
    expect(made?.text).toBe('Luna is free.');
    expect(made?.cameras).toEqual([
      {
        photo: new Uint8Array(Buffer.from('a cat')),
        caption: 'Luna’s camera, 22/12, 12:39',
        failed: 'The picture from Luna’s camera could not be sent.',
      },
    ]);
    const alone = inChat({ cameras: [seen] }, 'uk');
    expect(alone?.text).toBe('');
    expect(alone?.cameras[0]?.caption).toBe('Камера принтера Luna, 22.12, 12:39');
  });

  it('says in words why a camera shows nothing', () => {
    const silent = { ...unseen, failure: 'no_answer' as const };
    const none = { ...unseen, printer: 'Tiger', failure: 'no_camera' as const };
    const made = inChat({ answer: 'Both are free.', cameras: [silent, none] });
    expect(made?.text).toBe(
      'Both are free.\n\nLuna’s camera gave no picture.\nTiger has no camera to show.',
    );
    expect(made?.cameras).toEqual([]);
    expect(said({ cameras: [silent, none] }, 'uk')).toBe(
      'Камера принтера Luna не дала кадру.\nПринтер Tiger не має камери, яку можна показати.',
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
    expect(said({ outcome: 'docs_off', pages: [page] }, 'en', 'http://farm')).toBe(
      'How to do that is in the documentation:\nConnect Spoolman: http://farm/docs/getting-started/spoolman#add',
    );
    expect(said({ outcome: 'docs_off' }, 'uk', 'http://farm')).toBe(
      'Як це зробити, написано в документації:\nДокументація: http://farm/docs/uk/',
    );
  });

  it('says when to ask again, in the chat’s time zone, with the date when it is another day', () => {
    const limit = (retryAt: string, timeZone: string) =>
      answerInChat(
        answer({ outcome: 'limit', retryAt }),
        { language: 'en', timeZone },
        { now: NOW },
      )?.text;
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
