import { DEFAULT_SETTINGS, type Spool } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { colourNamesOf, spoolColourName } from './colour-names.ts';
import { takeOf } from './routes/visit-messages.ts';

/** A Spoolman spool of the cat wand's feather filament: Spoolman knows only its colour code. */
const feathers: Spool = {
  id: '12',
  filamentId: '7',
  material: 'PETG',
  colour: '000000',
  remainingG: 800,
  initialG: 1000,
  source: 'spoolman',
};

const names = new Map([['7', 'Midnight whisker']]);

describe('colourNamesOf', () => {
  const noEffects = { list: async () => [] };

  it('puts a filament’s effect after its colour, in the language asked', async () => {
    const colours = {
      listNamed: async () => [
        {
          id: 'c1',
          name: 'Orange',
          hex: null,
          otherNames: [],
          filamentIds: ['7', '8'],
          deleted: false,
        },
      ],
      namedFilaments: async () => new Map([['c1', ['7', '8']]]),
    };
    const effects = {
      list: async () => [
        {
          id: 'e1',
          builtin: 'glow' as const,
          name: null,
          otherNames: [],
          filamentIds: ['7', '9'],
          deleted: false,
        },
      ],
    };
    // Filament 8 has no effect; filament 9 glows and has no colour name, so it has no words.
    expect(await colourNamesOf(colours, effects, 'en')).toEqual(
      new Map([
        ['7', 'Orange · Glow'],
        ['8', 'Orange'],
      ]),
    );
    expect((await colourNamesOf(colours, effects, 'uk')).get('7')).toBe('Orange · Світний');
  });

  it('gives each linked filament its named colour', async () => {
    const colours = {
      listNamed: async () => [
        {
          id: 'c1',
          name: 'Midnight whisker',
          hex: '#000000',
          otherNames: [],
          filamentIds: ['7', '8'],
          deleted: false,
        },
        { id: 'c2', name: '', hex: '#ffffff', otherNames: [], filamentIds: ['9'], deleted: false },
      ],
      namedFilaments: async () =>
        new Map([
          ['c1', ['7', '8']],
          ['c2', ['9']],
        ]),
    };
    expect(await colourNamesOf(colours, noEffects, 'en')).toEqual(
      new Map([
        ['7', 'Midnight whisker'],
        ['8', 'Midnight whisker'],
      ]),
    );
  });
});

describe('spoolColourName', () => {
  it('names a Spoolman spool by its filament’s named colour', () => {
    expect(spoolColourName(feathers, names)).toBe('Midnight whisker');
  });

  it('has no name for a Spoolman spool whose filament has none, rather than the code', () => {
    expect(spoolColourName({ ...feathers, filamentId: '99' }, names)).toBeNull();
    expect(spoolColourName({ ...feathers, filamentId: null }, names)).toBeNull();
  });

  it('takes a hand-entered filament’s own words', () => {
    const manual = { ...feathers, source: 'manual' as const, filamentId: null, colour: 'tabby' };
    expect(spoolColourName(manual, names)).toBe('tabby');
    expect(spoolColourName({ ...manual, colour: ' ' }, names)).toBeNull();
  });
});

describe('takeOf (the visit message’s “Take:” line)', () => {
  it('counts the spools to bring by the filament in words, never by its code', () => {
    const tabby = { ...feathers, source: 'manual' as const, filamentId: null, colour: 'tabby' };
    expect(takeOf([feathers, { ...feathers, id: '13' }, tabby], names)).toEqual([
      { filament: 'PETG, Midnight whisker', spools: 2 },
      { filament: 'PETG, tabby', spools: 1 },
    ]);
    expect(takeOf([feathers], new Map())).toEqual([{ filament: 'PETG', spools: 1 }]);
  });

  it('names the filament as the spool label’s first line, with its maker', () => {
    const named = { ...feathers, filamentName: 'Feather Black', vendor: 'Meow Filaments' };
    expect(takeOf([named, { ...named, id: '13', comment: 'dried' }], names)).toEqual([
      { filament: 'Feather Black PETG · Meow Filaments', spools: 2 },
    ]);
    const byColour = {
      ...DEFAULT_SETTINGS,
      spoolTitle: 'colourName' as const,
      spoolShowVendor: 'off' as const,
    };
    expect(takeOf([named], names, byColour)).toEqual([
      { filament: 'PETG, Midnight whisker', spools: 1 },
    ]);
  });
});
