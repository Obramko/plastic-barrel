import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings.ts';
import {
  filamentWords,
  type SpoolLabelFacts,
  type SpoolLabelSettings,
  spoolDetailText,
  spoolLabelParts,
} from './spool-label.ts';

const defaults: SpoolLabelSettings = {
  spoolTitle: DEFAULT_SETTINGS.spoolTitle,
  spoolShowVendor: DEFAULT_SETTINGS.spoolShowVendor,
  spoolShowNumber: DEFAULT_SETTINGS.spoolShowNumber,
  spoolShowComment: DEFAULT_SETTINGS.spoolShowComment,
};
const byColour: SpoolLabelSettings = { ...defaults, spoolTitle: 'colourName' };

const whiskers: SpoolLabelFacts = {
  source: 'spoolman',
  id: '1378',
  material: 'PETG',
  colour: 'c8322d',
  filamentName: 'Whiskers Red',
  vendor: 'Meow Filaments',
  comment: 'dried 12.12',
  colourName: 'red',
};

describe('spoolLabelParts', () => {
  it('names a spool by its filament, the material appended when the name lacks it', () => {
    expect(spoolLabelParts(whiskers, defaults).title).toBe('Whiskers Red PETG');
  });

  it('does not append the material a name already holds, whatever its case', () => {
    const facts = { ...whiskers, filamentName: 'whiskers red petg' };
    expect(spoolLabelParts(facts, defaults).title).toBe('whiskers red petg');
  });

  it('names a spool by the farm colour name when the setting says so', () => {
    expect(spoolLabelParts(whiskers, byColour).title).toBe('PETG, red');
  });

  it('falls back to the filament name when the farm has no colour name', () => {
    const facts = { ...whiskers, colourName: null };
    expect(spoolLabelParts(facts, byColour).title).toBe('Whiskers Red PETG');
  });

  it('falls back to the colour name, then the material, without a filament name', () => {
    expect(spoolLabelParts({ ...whiskers, filamentName: null }, defaults).title).toBe('PETG, red');
    const bare = { ...whiskers, filamentName: '  ', colourName: null };
    expect(spoolLabelParts(bare, defaults).title).toBe('PETG');
    expect(spoolLabelParts(bare, byColour).title).toBe('PETG');
  });

  it('names a hand-entered filament by its material and typed colour in both modes', () => {
    const manual: SpoolLabelFacts = {
      source: 'manual',
      id: null,
      material: 'PETG',
      colour: 'orange',
      colourName: 'orange',
    };
    for (const settings of [defaults, byColour]) {
      expect(spoolLabelParts(manual, settings)).toEqual({
        title: 'PETG, orange',
        manual: true,
        vendor: null,
        number: null,
        comment: null,
      });
    }
    expect(spoolLabelParts({ ...manual, colour: ' ' }, defaults).title).toBe('PETG');
  });

  it('gives the maker and the number by default, and no comment', () => {
    expect(spoolLabelParts(whiskers, defaults)).toEqual({
      title: 'Whiskers Red PETG',
      manual: false,
      vendor: 'Meow Filaments',
      number: '1378',
      comment: null,
    });
  });

  it('gives the comment when switched on, and nothing switched off', () => {
    expect(spoolLabelParts(whiskers, { ...defaults, spoolShowComment: 'on' }).comment).toBe(
      'dried 12.12',
    );
    const none = spoolLabelParts(whiskers, {
      ...defaults,
      spoolShowVendor: 'off',
      spoolShowNumber: 'off',
    });
    expect([none.vendor, none.number, none.comment]).toEqual([null, null, null]);
  });

  it('leaves out empty fields', () => {
    const facts = { ...whiskers, vendor: ' ', comment: '' };
    const parts = spoolLabelParts(facts, { ...defaults, spoolShowComment: 'on' });
    expect([parts.vendor, parts.comment]).toEqual([null, null]);
  });
});

describe('spoolDetailText', () => {
  it('joins the parts with a middle dot, the number after №', () => {
    expect(spoolDetailText(spoolLabelParts(whiskers, defaults))).toBe(
      'Whiskers Red PETG · Meow Filaments · №1378',
    );
  });
});

describe('filamentWords', () => {
  it('gives the first line and the maker, never the number or the comment', () => {
    expect(filamentWords(whiskers, { ...defaults, spoolShowComment: 'on' })).toBe(
      'Whiskers Red PETG · Meow Filaments',
    );
    expect(filamentWords(whiskers, { ...defaults, spoolShowVendor: 'off' })).toBe(
      'Whiskers Red PETG',
    );
  });
});
