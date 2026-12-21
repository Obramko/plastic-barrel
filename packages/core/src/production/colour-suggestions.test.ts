import { describe, expect, it } from 'vitest';
import { type AiColourPick, suggestColours } from './colour-suggestions.ts';
import type { NamedColour } from './model.ts';
import type { SpoolmanFilament } from './spoolman.ts';

function filament(
  id: string,
  name: string,
  colourHex: string | null,
  extra: Partial<SpoolmanFilament> = {},
): SpoolmanFilament {
  return {
    id,
    name,
    vendor: 'Whisker Works',
    material: 'PLA',
    colourHex,
    multiColourHexes: null,
    multiColourKind: null,
    ...extra,
  };
}

function colour(
  id: string,
  name: string,
  hex: string | null,
  otherNames: string[] = [],
  filamentIds: string[] = [],
): NamedColour {
  return { id, name, hex, otherNames, filamentIds };
}

function suggest(
  colours: NamedColour[],
  filaments: SpoolmanFilament[],
  ai: AiColourPick[] | null = null,
) {
  return suggestColours({
    colours,
    filaments: new Map(filaments.map((entry) => [entry.id, entry])),
    ai,
  });
}

function rowOf(result: ReturnType<typeof suggest>, filamentId: string) {
  return result.rows.find((row) => row.filamentId === filamentId);
}

const BLACK = colour('black', 'Black', '#000000', ['чорний']);
const RED = colour('red', 'Red', '#c0392b');
const KHAKI = colour('khaki', 'Khaki', '#8f8456');
const LIGHT_BLUE = colour('light-blue', 'Light Blue', '#87ceeb');
const TABBY = filament('tabby', 'Tabby Red-Black', null, {
  multiColourHexes: ['#c0392b', '#000000'],
  multiColourKind: 'coaxial',
});

describe('word signals', () => {
  it('match a colour name as a whole word without regard to case', () => {
    const result = suggest(
      [BLACK],
      [filament('1', 'Whiskers BLACK', null), filament('2', 'Blackberry Wand', null)],
    );
    expect(rowOf(result, '1')?.signals).toEqual([
      { source: 'word', colourId: 'black', word: 'Black' },
    ]);
    expect(rowOf(result, '2')).toBeUndefined();
    expect(result.withoutSuggestion).toEqual([{ filamentId: '2', allowedColourIds: ['black'] }]);
  });

  it('match a name of several words as a phrase, and other names', () => {
    const result = suggest(
      [BLACK, LIGHT_BLUE],
      [filament('1', 'Feather light blue PETG', null), filament('2', 'Котик Чорний', null)],
    );
    expect(rowOf(result, '1')?.suggestion).toEqual({ colourId: 'light-blue' });
    expect(rowOf(result, '2')?.signals).toEqual([
      { source: 'word', colourId: 'black', word: 'чорний' },
    ]);
  });

  it('pick the colour nearest by hex when words of two colours match, and none without a hex', () => {
    const colours = [BLACK, RED];
    const result = suggest(colours, [
      filament('1', 'Black and Red Tabby', '#c84a3a'),
      filament('2', 'Black and Red Tabby', null),
    ]);
    expect(rowOf(result, '1')?.signals).toContainEqual({
      source: 'word',
      colourId: 'red',
      word: 'Red',
    });
    expect(rowOf(result, '1')?.signals.filter((signal) => signal.source === 'word')).toHaveLength(
      1,
    );
    expect(rowOf(result, '2')).toBeUndefined();
  });
});

describe('hex signals', () => {
  it('name the nearest colour within a distance of 10', () => {
    const result = suggest(
      [BLACK, RED],
      [filament('near', 'Laser Mouse', '#d35a4a'), filament('far', 'Scratcher', '#d9604f')],
    );
    expect(rowOf(result, 'near')?.signals).toEqual([{ source: 'hex', colourId: 'red' }]);
    expect(rowOf(result, 'far')).toBeUndefined();
  });

  it('measure against the colour hex and its linked filaments of one colour', () => {
    const black = colour('black', 'Black', '#000000', [], ['linked']);
    const result = suggest(
      [black],
      [filament('linked', 'Soot Wand', '#303030'), filament('new', 'Ash Mouse', '#353535')],
    );
    expect(rowOf(result, 'new')?.signals).toEqual([{ source: 'hex', colourId: 'black' }]);
    expect(rowOf(result, 'linked')).toBeUndefined();
  });

  it('give nothing for a filament without a hex', () => {
    expect(suggest([BLACK], [filament('1', 'Kitten', null)]).rows).toEqual([]);
  });
});

describe('filaments of several colours', () => {
  it('only join colours of the same combination, with a hex signal when one exists', () => {
    const redBlack = colour('red-black', 'Red and black', null, [], ['old-tabby']);
    const oldTabby = filament('old-tabby', 'Old Tabby', null, {
      multiColourHexes: ['#c0392b', '#000000'],
      multiColourKind: 'coaxial',
    });
    const result = suggest([BLACK, redBlack], [oldTabby, TABBY]);
    const row = rowOf(result, 'tabby');
    expect(row?.allowedColourIds).toEqual(['black', 'red-black']);
    expect(row?.signals).toEqual([
      { source: 'word', colourId: 'black', word: 'Black' },
      { source: 'hex', colourId: 'red-black' },
    ]);
  });

  it('may not join a colour of single-colour filaments', () => {
    const black = colour('black', 'Black', '#000000', [], ['soot']);
    const result = suggest([black], [filament('soot', 'Soot', '#000000'), TABBY]);
    expect(rowOf(result, 'tabby')).toBeUndefined();
    const single = suggest(
      [colour('rb', 'Red and black', null, [], ['tabby'])],
      [TABBY, filament('x', 'Red and black wand', '#c0392b')],
    );
    expect(rowOf(single, 'x')).toBeUndefined();
  });
});

describe('merging signals', () => {
  it('ticks a row when two signals name the same colour', () => {
    const result = suggest([BLACK], [filament('1', 'Whiskers Black', '#141414')]);
    expect(rowOf(result, '1')).toMatchObject({ suggestion: { colourId: 'black' }, ticked: true });
  });

  it('breaks a tie by word, then AI, then hex', () => {
    const colours = [BLACK, RED, KHAKI];
    const wordAndHex = suggest(colours, [filament('1', 'Red Mouse', '#000000')]);
    expect(rowOf(wordAndHex, '1')).toMatchObject({
      suggestion: { colourId: 'red' },
      ticked: false,
    });
    const aiAndHex = suggest(
      colours,
      [filament('2', 'Laser Mouse', '#000000')],
      [{ filamentId: '2', colour: 'Khaki', newHex: null, isNew: false }],
    );
    expect(rowOf(aiAndHex, '2')?.suggestion).toEqual({ colourId: 'khaki' });
  });

  it('skips filaments that already have a colour name', () => {
    const black = colour('black', 'Black', '#000000', [], ['1']);
    expect(suggest([black], [filament('1', 'Black Wand', '#000000')]).rows).toEqual([]);
  });
});

describe('AI picks', () => {
  it('count an existing colour by name or other name, trimmed and without regard to case', () => {
    const result = suggest(
      [BLACK],
      [filament('1', 'Midnight', null), filament('2', 'Night', null)],
      [
        { filamentId: '1', colour: '  ЧОРНИЙ ', newHex: null, isNew: false },
        { filamentId: '2', colour: 'black', newHex: null, isNew: false },
      ],
    );
    expect(rowOf(result, '1')?.signals).toEqual([{ source: 'ai', colourId: 'black' }]);
    expect(rowOf(result, '2')?.suggestion).toEqual({ colourId: 'black' });
  });

  it('ignore a colour the farm lacks unless it is marked new', () => {
    const result = suggest(
      [BLACK],
      [filament('1', 'Midnight', null)],
      [{ filamentId: '1', colour: 'Чорна', newHex: null, isNew: false }],
    );
    expect(result.rows).toEqual([]);
    expect(result.newColours).toEqual([]);
  });

  it('group new colours by name and suggest one only when no existing colour has a signal', () => {
    const result = suggest(
      [KHAKI],
      [
        filament('1', 'Tabby Coyote 3kg', '#81613c'),
        filament('2', 'Whiskers Coyote', '#81613c'),
        filament('3', 'Kitten Khaki', '#948a5c'),
      ],
      [
        { filamentId: '1', colour: 'Coyote', newHex: '#81613c', isNew: true },
        { filamentId: '2', colour: 'coyote ', newHex: '#82623d', isNew: true },
        { filamentId: '3', colour: 'Olive', newHex: '#808000', isNew: true },
      ],
    );
    expect(result.newColours).toEqual([
      { key: 'coyote', name: 'Coyote', hex: '#81613c', filamentIds: ['1', '2'] },
      { key: 'olive', name: 'Olive', hex: '#808000', filamentIds: ['3'] },
    ]);
    expect(rowOf(result, '1')).toMatchObject({
      suggestion: { newColour: 'coyote' },
      ticked: false,
    });
    expect(rowOf(result, '3')).toMatchObject({ suggestion: { colourId: 'khaki' } });
    expect(rowOf(result, '3')?.signals).toContainEqual({ source: 'ai', newColour: 'olive' });
  });

  it('give a new colour no hex when it is for a filament of several colours', () => {
    const result = suggest(
      [BLACK],
      [TABBY],
      [{ filamentId: 'tabby', colour: 'Red-black', newHex: '#c0392b', isNew: true }],
    );
    expect(result.newColours).toEqual([
      { key: 'red-black', name: 'Red-black', hex: null, filamentIds: ['tabby'] },
    ]);
  });

  it('drop a new colour for a filament of several colours whose name leaves one of them out', () => {
    const blackBluePurple = (id: string) =>
      filament(id, 'Black Blue Purple', null, {
        multiColourHexes: ['#000000', '#123d94', '#a32eb5'],
        multiColourKind: 'coaxial',
      });
    const pick = (id: string, colour: string): AiColourPick => ({
      filamentId: id,
      colour,
      newHex: null,
      isNew: true,
    });
    const result = suggest(
      [colour('black', 'Чорний', '#000000'), colour('yellow', 'Жовтий', '#ffd700')],
      ['53', '54', '55', '56', '57'].map(blackBluePurple),
      [
        pick('53', 'Чорно-синій'),
        pick('54', 'Чорно-синьо-фіолетовий'),
        pick('55', 'Black, blue and purple'),
        pick('56', 'Rainbow'),
        pick('57', 'Black and blue'),
      ],
    );
    expect(result.newColours.map((entry) => entry.name)).toEqual([
      'Чорно-синьо-фіолетовий',
      'Black, blue and purple',
    ]);
    expect(result.withoutSuggestion.map((entry) => entry.filamentId)).toEqual(['53', '56', '57']);
  });

  it('give one new colour to filaments of one name only when their colours agree', () => {
    const green = (id: string, hex: string) => filament(id, `Kitten ${id}`, hex);
    const pick = (id: string): AiColourPick => ({
      filamentId: id,
      colour: 'Зелений',
      newHex: null,
      isNew: true,
    });
    const mix = (id: string, hexes: string[]) =>
      filament(id, `Kitten ${id}`, null, { multiColourHexes: hexes, multiColourKind: 'coaxial' });
    const result = suggest(
      [],
      [
        green('1', '#2e8b57'),
        green('2', '#2f8c58'),
        green('3', '#9acd32'),
        mix('4', ['#2e8b57', '#ffd700']),
        mix('5', ['#90ee90', '#ffff00']),
      ],
      [
        pick('1'),
        pick('2'),
        pick('3'),
        { ...pick('4'), colour: 'Зелено-жовтий' },
        { ...pick('5'), colour: 'Зелено-жовтий' },
      ],
    );
    expect(
      result.newColours.map(({ key, name, filamentIds }) => ({ key, name, filamentIds })),
    ).toEqual([
      { key: 'зелений', name: 'Зелений', filamentIds: ['1', '2'] },
      { key: 'зелений~2', name: 'Зелений', filamentIds: ['3'] },
      { key: 'зелено-жовтий', name: 'Зелено-жовтий', filamentIds: ['4'] },
      { key: 'зелено-жовтий~2', name: 'Зелено-жовтий', filamentIds: ['5'] },
    ]);
    expect(rowOf(result, '3')?.suggestion).toEqual({ newColour: 'зелений~2' });
  });

  it('treat a new colour named like an existing one as that colour', () => {
    const result = suggest(
      [BLACK],
      [filament('1', 'Midnight', null)],
      [{ filamentId: '1', colour: 'Чорний', newHex: '#000000', isNew: true }],
    );
    expect(rowOf(result, '1')?.suggestion).toEqual({ colourId: 'black' });
    expect(result.newColours).toEqual([]);
  });

  it('ignore picks for unknown or already named filaments', () => {
    const black = colour('black', 'Black', '#000000', [], ['1']);
    const result = suggest(
      [black],
      [filament('1', 'Midnight', null)],
      [
        { filamentId: '1', colour: 'Black', newHex: null, isNew: false },
        { filamentId: 'ghost', colour: 'Black', newHex: null, isNew: false },
      ],
    );
    expect(result.rows).toEqual([]);
  });
});
