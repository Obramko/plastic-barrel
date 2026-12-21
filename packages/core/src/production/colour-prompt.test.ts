import { describe, expect, it } from 'vitest';
import { type TextModel, TextModelError } from '../ai/text-model.ts';
import { askForColours, colourPrompt, parseColourAnswer } from './colour-prompt.ts';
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
      [BLACK, KHAKI],
      [
        filament('1'),
        filament('2', { colourHex: null, translucentHex: '#ff8800' }),
        filament('3', {
          colourHex: null,
          multiColourHexes: ['#000000', '#ff8800'],
          multiColourKind: 'coaxial',
        }),
        filament('4', { vendor: null, colourHex: null }),
      ],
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
});

describe('parsing the answer', () => {
  const ids = ['a', 'b', 'c'];

  it('takes existing and new colours by number, inside fences and after thinking', () => {
    const text = `<think>hmm</think>Here you go:
\`\`\`json
{"links":[{"id":"1","colour":"Чорний","new":false},{"id":2,"colour":"Койот","new":true,"hex":"#81613C"},{"id":"3","colour":null},{"id":"9","colour":"Чорний"}]}
\`\`\``;
    expect(parseColourAnswer(text, ids)).toEqual([
      { filamentId: 'a', colour: 'Чорний', newHex: null, isNew: false },
      { filamentId: 'b', colour: 'Койот', newHex: '#81613c', isNew: true },
    ]);
  });

  it('refuses an answer that is not JSON', () => {
    expect(() => parseColourAnswer('I cannot help with that.', ids)).toThrow(TextModelError);
    expect(() => parseColourAnswer('{"links": "none"}', ids)).toThrow(TextModelError);
  });
});

describe('asking a model', () => {
  it('sends batches of 40, at most 4 at a time, and joins the picks', async () => {
    let running = 0;
    let most = 0;
    const sizes: number[] = [];
    const model: TextModel = {
      async complete(prompt) {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        const lines = prompt.user.split('\n').filter((line) => /^\d+ \| /.test(line));
        sizes.push(lines.length);
        return JSON.stringify({
          links: lines.map((line) => ({ id: line.split(' ')[0], colour: 'Чорний', new: false })),
        });
      },
    };
    const filaments = Array.from({ length: 205 }, (_, i) => filament(String(i)));
    const picks = await askForColours(model, [BLACK], filaments, new AbortController().signal);
    expect(sizes.sort((a, b) => b - a)).toEqual([40, 40, 40, 40, 40, 5]);
    expect(most).toBe(4);
    expect(picks).toHaveLength(205);
    expect(new Set(picks.map((pick) => pick.filamentId)).size).toBe(205);
  });

  it('fails as a whole when one batch fails, and asks nothing for no filaments', async () => {
    let calls = 0;
    const failing: TextModel = {
      async complete() {
        calls += 1;
        throw new TextModelError('rate_limited', 'too many requests');
      },
    };
    await expect(
      askForColours(failing, [BLACK], [filament('1')], new AbortController().signal),
    ).rejects.toMatchObject({ failure: 'rate_limited' });
    expect(await askForColours(failing, [BLACK], [], new AbortController().signal)).toEqual([]);
    expect(calls).toBe(1);
  });
});
