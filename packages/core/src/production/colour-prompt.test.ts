import { describe, expect, it } from 'vitest';
import { type TextModel, TextModelError } from '../ai/text-model.ts';
import {
  askForColours,
  type ColourQuestion,
  colourPrompt,
  parseColourAnswer,
} from './colour-prompt.ts';
import type { FilamentEffect } from './effects.ts';
import type { NamedColour } from './model.ts';
import type { SpoolmanFilament } from './spoolman.ts';

const BLACK: NamedColour = {
  id: 'b',
  name: 'Чорний',
  hex: '#000000',
  otherNames: ['black'],
  filamentIds: [],
};
const KHAKI: NamedColour = { id: 'k', name: 'Хакі', hex: null, otherNames: [], filamentIds: [] };
const GLOW: FilamentEffect = {
  id: 'glow',
  builtin: 'glow',
  name: null,
  otherNames: ['luminous'],
  filamentIds: [],
};

function question(over: Partial<ColourQuestion>): ColourQuestion {
  return {
    colours: [BLACK],
    effects: [GLOW],
    filaments: [],
    knownColours: new Map(),
    language: 'uk',
    ...over,
  };
}

function filament(id: string, extra: Partial<SpoolmanFilament> = {}): SpoolmanFilament {
  return {
    id: `spoolman-${id}`,
    name: `Whiskers ${id}`,
    vendor: 'Whisker Works',
    material: 'PLA',
    colourHex: '#141414',
    multiColourHexes: null,
    multiColourKind: null,
    ...extra,
  };
}

describe('the colour prompt', () => {
  it('lists colours with their other names, and filaments by number only', () => {
    const { prompt, filamentIds } = colourPrompt(
      question({
        colours: [BLACK, KHAKI],
        filaments: [
          filament('1'),
          filament('2', { colourHex: null, translucentHex: '#ff8800' }),
          filament('3', {
            colourHex: null,
            multiColourHexes: ['#000000', '#ff8800'],
            multiColourKind: 'coaxial',
          }),
          filament('4', { vendor: null, colourHex: null }),
        ],
      }),
    );
    expect(filamentIds).toEqual(['spoolman-1', 'spoolman-2', 'spoolman-3', 'spoolman-4']);
    expect(prompt.user).toContain('- Чорний (also: black), #000000');
    expect(prompt.user).toContain('- Хакі, no hex');
    expect(prompt.user).toContain('1 | Whisker Works | Whiskers 1 | PLA | #141414');
    expect(prompt.user).toContain('2 | Whisker Works | Whiskers 2 | PLA | #ff8800, transparent');
    expect(prompt.user).toContain('several colours (coaxial): #000000, #ff8800');
    expect(prompt.user).toContain('4 | unknown maker | Whiskers 4 | PLA | no hex');
    expect(prompt.user).not.toContain('spoolman-');
    expect(prompt.system).toContain('A wrong colour is worse than none');
  });

  it('lists effects with every word for them, and says what is no effect', () => {
    const { prompt } = colourPrompt(question({ filaments: [filament('1')] }));
    expect(prompt.user).toContain('- Світний (also: Glow, luminous)');
    expect(prompt.system).toMatch(/Finishes such as .* do not change it/);
    for (const word of ['pastel', 'glossy', 'ordinary', 'Hyper']) {
      expect(prompt.system.toLowerCase()).toContain(word.toLowerCase());
    }
    expect(colourPrompt(question({ language: 'en' })).prompt.user).toContain(
      '- Glow (also: Світний, luminous)',
    );
  });

  it('asks for the effect only when the filament has a colour name', () => {
    const { prompt } = colourPrompt(
      question({
        filaments: [filament('1'), filament('2')],
        knownColours: new Map([['spoolman-2', 'Чорний']]),
      }),
    );
    expect(prompt.user).toContain('1 | Whisker Works | Whiskers 1 | PLA | #141414\n');
    expect(prompt.user).toContain(
      '2 | Whisker Works | Whiskers 2 | PLA | #141414 | colour known: Чорний, name only the effect',
    );
  });
});

describe('parsing the answer', () => {
  const ids = ['a', 'b', 'c'];

  it('takes existing and new colours by number, inside fences and after thinking', () => {
    const text = `<think>hmm</think>Here you go:
\`\`\`json
{"links":[{"id":"1","colour":"Чорний","new":false},{"id":2,"colour":"Койот","new":true,"hex":"#81613C"},{"id":"3","colour":null},{"id":"9","colour":"Чорний"}]}
\`\`\``;
    expect(parseColourAnswer(text, ids)).toEqual({
      colours: [
        { filamentId: 'a', colour: 'Чорний', newHex: null, isNew: false },
        { filamentId: 'b', colour: 'Койот', newHex: '#81613c', isNew: true },
      ],
      effects: [],
    });
  });

  it('takes effects beside colours and without them', () => {
    const text = JSON.stringify({
      links: [
        { id: '1', colour: null, effect: 'Glow', newEffect: false },
        { id: '2', colour: 'Чорний', new: false, effect: 'Photochromic', newEffect: true },
        { id: '3', colour: 'Чорний', new: false, effect: null },
      ],
    });
    const { colours, effects } = parseColourAnswer(text, ids);
    expect(colours.map((pick) => pick.filamentId)).toEqual(['b', 'c']);
    expect(effects).toEqual([
      { filamentId: 'a', effect: 'Glow', isNew: false },
      { filamentId: 'b', effect: 'Photochromic', isNew: true },
    ]);
  });

  it('drops a new name in Russian, and keeps a listed one', () => {
    const russian = JSON.stringify({
      links: [
        {
          id: '1',
          colour: 'Чёрный',
          new: true,
          hex: '#000000',
          effect: 'Блёстки',
          newEffect: true,
        },
        { id: '2', colour: 'Чёрный', new: false, effect: 'Блёстки', newEffect: false },
      ],
    });
    const { colours, effects } = parseColourAnswer(russian, ['a', 'b']);
    expect(colours.map(({ filamentId }) => filamentId)).toEqual(['b']);
    expect(effects.map(({ filamentId }) => filamentId)).toEqual(['b']);
  });

  it('refuses an answer that is not JSON', () => {
    expect(() => parseColourAnswer('I cannot help with that.', ids)).toThrow(TextModelError);
    expect(() => parseColourAnswer('{"links": "none"}', ids)).toThrow(TextModelError);
  });
});

describe('asking a model', () => {
  const never = new AbortController().signal;
  const many = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, i) => filament(`${prefix}${i}`));
  const known = (filaments: SpoolmanFilament[]) =>
    new Map(filaments.map((entry) => [entry.id, 'Чорний']));
  const linesOf = (user: string) => user.split('\n').filter((line) => /^\d+ \| /.test(line));
  const answerFor = (user: string) =>
    JSON.stringify({
      links: linesOf(user).map((line) => ({
        id: line.split(' ')[0],
        colour: line.includes('colour known') ? null : 'Чорний',
        effect: 'Glow',
      })),
    });

  it('sends batches of 40, at most 4 at a time, and joins the picks', async () => {
    let running = 0;
    let most = 0;
    const sizes: number[] = [];
    const model: TextModel = {
      async complete({ user }) {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        sizes.push(linesOf(user).length);
        return answerFor(user);
      },
    };
    const picks = await askForColours(model, question({ filaments: many(205, 'n') }), never);
    expect(sizes.sort((a, b) => b - a)).toEqual([40, 40, 40, 40, 40, 5]);
    expect(most).toBe(4);
    expect(new Set(picks.colours.map((pick) => pick.filamentId)).size).toBe(205);
    expect(picks.effects).toHaveLength(205);
    expect(picks.unchecked).toBe(0);
  });

  it('fails as a whole when a request for colours fails, and asks nothing for no filaments', async () => {
    let calls = 0;
    const failing: TextModel = {
      async complete() {
        calls += 1;
        throw new TextModelError('rate_limited', 'too many requests');
      },
    };
    const coloured = many(3, 'c');
    await expect(
      askForColours(
        failing,
        question({ filaments: [...coloured, filament('1')], knownColours: known(coloured) }),
        never,
      ),
    ).rejects.toMatchObject({ failure: 'rate_limited' });
    expect(calls).toBe(1);
    expect(await askForColours(failing, question({}), never)).toEqual({
      colours: [],
      effects: [],
      unchecked: 0,
    });
    expect(calls).toBe(1);
  });

  it('asks about filaments without a colour name first, and outlives a failure about the rest', async () => {
    const coloured = many(60, 'c');
    const asked: number[] = [];
    const model: TextModel = {
      async complete({ user }) {
        const lines = linesOf(user);
        asked.push(lines.filter((line) => line.includes('colour known')).length);
        if (lines.length === 40 && user.includes('Whiskers c0 ')) {
          throw new TextModelError('rate_limited', 'too many requests');
        }
        return answerFor(user);
      },
    };
    const picks = await askForColours(
      model,
      question({ filaments: [...coloured, ...many(50, 'n')], knownColours: known(coloured) }),
      never,
    );
    expect(asked).toEqual([0, 0, 40, 20]);
    expect(picks.colours).toHaveLength(50);
    expect(picks.effects).toHaveLength(70);
    expect(picks.unchecked).toBe(40);
  });

  it('keeps the colours when time runs out during the rest', async () => {
    const coloured = many(250, 'c');
    const time = new AbortController();
    const model: TextModel = {
      complete: ({ user }, { signal }) =>
        user.includes('colour known')
          ? new Promise((_, reject) => {
              signal.addEventListener('abort', () =>
                reject(new TextModelError('timeout', 'too slow')),
              );
              setTimeout(() => time.abort(), 5);
            })
          : Promise.resolve(answerFor(user)),
    };
    const picks = await askForColours(
      model,
      question({ filaments: [...coloured, filament('1')], knownColours: known(coloured) }),
      time.signal,
    );
    expect(picks.colours).toHaveLength(1);
    expect(picks.unchecked).toBe(250);
  });

  it('says why when nothing at all was answered', async () => {
    const coloured = many(3, 'c');
    const failing: TextModel = {
      complete: () => Promise.reject(new TextModelError('key_rejected', 'no')),
    };
    await expect(
      askForColours(
        failing,
        question({ filaments: coloured, knownColours: known(coloured) }),
        never,
      ),
    ).rejects.toMatchObject({ failure: 'key_rejected' });
  });
});
