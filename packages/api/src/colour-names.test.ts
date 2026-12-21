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
  it('gives each linked filament its named colour', async () => {
    const colours = {
      listNamed: async () => [
        {
          id: 'c1',
          name: 'Midnight whisker',
          hex: '#000000',
          otherNames: [],
          filamentIds: ['7', '8'],
        },
        { id: 'c2', name: '', hex: '#ffffff', otherNames: [], filamentIds: ['9'] },
      ],
      namedFilaments: async () =>
        new Map([
          ['c1', ['7', '8']],
          ['c2', ['9']],
        ]),
    };
    expect(await colourNamesOf(colours)).toEqual(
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
