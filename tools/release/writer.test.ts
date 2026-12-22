import { NO_RUSSIAN_RULE, type TextModel, TextModelError } from '@plastic-barrel/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Change } from './changes.ts';
import type { Notes } from './pages.ts';
import { appNames, translateNotes, writeNotes } from './writer.ts';

const changes: Change[] = [
  { number: 5, type: 'feat', breaking: false, title: 'a red feather clip' },
  { number: 6, type: 'fix', breaking: false, title: 'the laser mouse stops' },
];
const input = { changes, descriptions: new Map([[5, 'The wand takes a red clip.']]) };

const good = {
  headline: 'The wand takes red clips.',
  before: [],
  items: [
    { area: 'filament', title: 'Red clips', text: 'The wand takes a red clip.', prs: [5] },
    { area: 'printers', title: '', text: 'The laser mouse stops when asked.', prs: [6] },
  ],
};

/** A model that gives these answers in turn and remembers what it was asked. */
function fake(...answers: (object | string | Error)[]) {
  const asked: { system: string; user: string }[] = [];
  const model: TextModel = {
    async complete(prompt) {
      asked.push(prompt);
      const answer = answers[asked.length - 1];
      if (answer === undefined) throw new Error('asked too often');
      if (answer instanceof Error) throw answer;
      return typeof answer === 'string' ? answer : JSON.stringify(answer);
    },
  };
  return { model, asked };
}
const saying = (text: string, more: object = {}) => ({
  ...good,
  items: [{ area: 'filament', title: '', text, prs: [5], ...more }],
});

describe('writeNotes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the model titles and descriptions and reads its notes', async () => {
    const { model, asked } = fake(good);
    const { notes, leftOut } = await writeNotes(model, input);
    expect(notes).toEqual(good);
    expect(leftOut).toEqual([]);
    expect(asked[0]?.system).toContain(NO_RUSSIAN_RULE);
    expect(asked[0]?.user).toContain('The wand takes a red clip.');
  });

  it('drops the name of a fix', async () => {
    const named = {
      ...good,
      items: good.items.map((item) => ({ ...item, title: 'Name' })),
    };
    const { notes } = await writeNotes(fake(named).model, input);
    expect(notes.items.map(({ title }) => title)).toEqual(['Name', '']);
  });

  it('names the pull requests the text leaves out', async () => {
    const { model } = fake(saying('The wand takes a red clip.'));
    expect((await writeNotes(model, input)).leftOut).toEqual([6]);
  });

  it.each([
    ['a number that is not in the release', saying('A clip.', { prs: [5, 99] }), '#99'],
    ['no number', saying('A clip.', { prs: [] }), 'no pull request'],
    ['an unknown area', saying('A clip.', { area: 'cats' }), 'cats'],
    ['a link', saying('See https://example.com for clips.'), 'link'],
    ['markdown for a link', saying('See [clips](clips).'), 'link'],
    ['an issue number', saying('A clip, see #5.'), 'link'],
    ['a mention', saying('Thanks to @whiskers.'), 'link'],
    ['a template', saying('A clip {{ cat }}.'), 'link'],
    ['Russian', saying('Красная клипса, если есть.'), 'Russian'],
    ['another language than asked', saying('Червона кліпса.'), 'English'],
    ['a dash', saying('A clip \u2014 red.'), 'dash'],
    ['no JSON', 'Here are your notes!', 'JSON'],
  ])('asks once more after %s, saying what was wrong', async (_name, bad, reason) => {
    const { model, asked } = fake(bad, good);
    expect((await writeNotes(model, input)).notes).toEqual(good);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.user).toContain(reason);
  });

  it('gives up after a second bad answer', async () => {
    const bad = saying('Красная клипса, если есть.');
    await expect(writeNotes(fake(bad, bad).model, input)).rejects.toThrow('Russian');
  });

  it('takes a second answer whose only fault is a dash', async () => {
    const dashed = saying('A clip \u2014 red.');
    const { notes } = await writeNotes(fake(dashed, dashed).model, input);
    expect(notes.items[0]?.text).toBe('A clip \u2014 red.');
  });

  it('wants a breaking change among what to do first', async () => {
    const breaking = changes.map((one) => ({ ...one, breaking: one.number === 6 }));
    const right = { ...good, before: [{ title: '', text: 'Charge the mouse.', prs: [6] }] };
    const { model, asked } = fake(good, right);
    const { notes } = await writeNotes(model, { ...input, changes: breaking });
    expect(notes.before).toHaveLength(1);
    expect(asked[1]?.user).toContain('#6');
  });

  it('asks again a while after a request that failed, but not with a rejected key', async () => {
    vi.useFakeTimers();
    const busy = new TextModelError('unreachable', 'The AI answered 529.');
    const second = fake(busy, good);
    const written = writeNotes(second.model, input);
    await vi.advanceTimersByTimeAsync(1000);
    expect(second.asked).toHaveLength(1);
    await vi.runAllTimersAsync();
    expect((await written).notes).toEqual(good);
    const { model, asked } = fake(new TextModelError('key_rejected', 'The AI answered 401.'));
    await expect(writeNotes(model, input)).rejects.toThrow('401');
    expect(asked).toHaveLength(1);
  });
});

describe('translateNotes', () => {
  const notes: Notes = good as Notes;
  const translated = {
    headline: 'Вудочка бере червоні кліпси.',
    'item 1 title': 'Червоні кліпси',
    'item 1 text': 'Вудочка бере червону кліпсу.',
    'item 2 text': 'Лазерна миша зупиняється, коли просять.',
  };

  it('keeps the items and their pull requests', async () => {
    const { model, asked } = fake(translated);
    const uk = await translateNotes(model, notes);
    expect(uk.items).toEqual([
      { ...good.items[0], title: 'Червоні кліпси', text: 'Вудочка бере червону кліпсу.' },
      { ...good.items[1], text: 'Лазерна миша зупиняється, коли просять.' },
    ]);
    expect(asked[0]?.system).toContain(NO_RUSSIAN_RULE);
  });

  it('translates a long text in parts', async () => {
    const sizes: number[] = [];
    const model: TextModel = {
      async complete({ user }) {
        const strings = Object.entries(JSON.parse(user) as Record<string, string>);
        sizes.push(strings.length);
        return JSON.stringify(
          Object.fromEntries(strings.map(([key, text]) => [key, `Кіт ${text.split(' ')[1]}`])),
        );
      },
    };
    const items = Array.from({ length: 70 }, (_, i) => ({
      area: 'queue',
      title: '',
      text: `Cat ${i}`,
      prs: [5],
    }));
    const uk = await translateNotes(model, { headline: 'Cat 100', before: [], items });
    expect(sizes).toEqual([30, 30, 11]);
    expect(uk.headline).toBe('Кіт 100');
    expect(uk.items.map(({ text }) => text)).toEqual(items.map((_, i) => `Кіт ${i}`));
  });

  it('asks once more when the translation changes a number', async () => {
    const english: Notes = {
      headline: 'Waits 30 seconds, not 1.5 minutes.',
      before: [],
      items: [],
    };
    const { model, asked } = fake(
      { headline: 'Чекає 90 секунд, а не 1,5 хвилини.' },
      { headline: 'Чекає 30 секунд, а не 1,5 хвилини.' },
    );
    expect((await translateNotes(model, english)).headline).toBe(
      'Чекає 30 секунд, а не 1,5 хвилини.',
    );
    expect(asked[1]?.user).toContain('other numbers');
  });

  it('is told what the app calls its buttons and pages', async () => {
    const { model, asked } = fake(translated);
    await translateNotes(model, notes, new Map([['Rejects', 'Брак']]));
    expect(asked[0]?.system).toContain('"Rejects": «Брак»');
  });

  it.each([
    ['a missing string', { ...translated, 'item 2 text': undefined }, 'item 2 text'],
    ['a string left in English', { ...translated, headline: good.headline }, 'headline'],
    ['Russian', { ...translated, headline: 'Удочка берёт красные клипсы.' }, 'Russian'],
  ])('asks once more after %s', async (_name, bad, reason) => {
    const { model, asked } = fake(bad, translated);
    expect((await translateNotes(model, notes)).headline).toBe(translated.headline);
    expect(asked[1]?.user).toContain(reason);
  });
});

describe('appNames', () => {
  const catalog = [
    ['Rejects', 'Брак'],
    ['Add customer', 'Додати клієнта'],
    ['Print', 'Друк'],
    ['Print', 'Друкувати'],
    ['Print', 'Друк'],
    ['Wand', ''],
    ['Spoolman', 'Spoolman'],
  ]
    .map(([id, text]) => `#: src/cats.tsx\nmsgid "${id}"\nmsgstr "${text}"\n`)
    .join('\n');

  it('finds the names a text uses, but not a word that only starts a sentence', () => {
    const text =
      'Print faster. The new Rejects page counts them. Press Add customer, then Wand in Spoolman.';
    expect([...appNames(text, catalog)]).toEqual([
      ['Rejects', 'Брак'],
      ['Add customer', 'Додати клієнта'],
    ]);
  });

  it('finds a name in backticks, also at the start of a sentence', () => {
    expect([...appNames('`Print` starts it.', catalog)]).toEqual([
      ['Print', 'Друк» or «Друкувати'],
    ]);
  });

  it('gives every translation of a name', () => {
    expect([...appNames('Press Print.', catalog)]).toEqual([['Print', 'Друк» or «Друкувати']]);
  });
});
