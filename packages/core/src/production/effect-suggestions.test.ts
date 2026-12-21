import { describe, expect, it } from 'vitest';
import { type AiEffectPick, suggestEffects } from './effect-suggestions.ts';
import type { BuiltinEffect, FilamentEffect } from './effects.ts';

function builtin(id: BuiltinEffect, otherNames: string[] = []): FilamentEffect {
  return { id, builtin: id, name: null, otherNames, filamentIds: [] };
}

const EFFECTS = [
  builtin('glitter', ['magic', 'galaxy']),
  builtin('glow'),
  builtin('matte', ['matt']),
  builtin('silk'),
  builtin('wood'),
];

function suggest(
  names: Record<string, string>,
  ai: AiEffectPick[] | null = null,
  marks: Record<string, string> = {},
) {
  const filaments = new Map(
    Object.entries(names).map(([id, name]) => [
      id,
      {
        id,
        name,
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: null,
        multiColourHexes: null,
        multiColourKind: null,
      },
    ]),
  );
  return suggestEffects({ effects: EFFECTS, marks: new Map(Object.entries(marks)), filaments, ai });
}

const pick = (filamentId: string, effect: string, isNew = false): AiEffectPick => ({
  filamentId,
  effect,
  isNew,
});

describe('effects found in names', () => {
  it('a word of one effect is certain', () => {
    expect(suggest({ 1: 'Tabby Glow Orange' }).byFilament.get('1')).toEqual({
      suggestion: { effectId: 'glow' },
      signals: [{ source: 'word', effectId: 'glow', word: 'Glow' }],
      certain: true,
    });
  });

  it('of two effects takes the one that comes first, and is not certain', () => {
    expect(suggest({ 1: 'Whiskers Silk Magic Red-Blue' }).byFilament.get('1')).toEqual({
      suggestion: { effectId: 'silk' },
      signals: [
        { source: 'word', effectId: 'silk', word: 'Silk' },
        { source: 'word', effectId: 'glitter', word: 'magic' },
      ],
      certain: false,
    });
  });

  it('matches whole words, with any kind of apostrophe', () => {
    const { byFilament } = suggest({
      1: 'Kitten Matterhorn Grey',
      2: 'Whiskers дерев’яний',
      3: 'Whiskers деревʼяний',
      4: "Whiskers ДЕРЕВ'ЯНИЙ",
    });
    expect(byFilament.has('1')).toBe(false);
    for (const id of ['2', '3', '4']) {
      expect(byFilament.get(id)?.suggestion).toEqual({ effectId: 'wood' });
    }
  });

  it('leaves a marked filament alone, one called ordinary too', () => {
    const names = { 1: 'Tabby Glow', 2: 'Kitten Glow' };
    const picks = [pick('1', 'silk'), pick('2', 'silk')];
    expect(suggest(names, picks, { 1: 'ordinary', 2: 'matte' }).byFilament.size).toBe(0);
  });
});

describe('effects the AI names', () => {
  it('agreeing with the word keep it certain, and disagreeing do not', () => {
    const { byFilament } = suggest({ 1: 'Tabby Glow', 2: 'Kitten Glow' }, [
      pick('1', 'світний'),
      pick('2', 'Silk'),
    ]);
    expect(byFilament.get('1')).toMatchObject({
      signals: [{ source: 'word' }, { source: 'ai', effectId: 'glow' }],
      certain: true,
    });
    expect(byFilament.get('2')).toEqual({
      suggestion: { effectId: 'glow' },
      signals: [
        { source: 'word', effectId: 'glow', word: 'Glow' },
        { source: 'ai', effectId: 'silk' },
      ],
      certain: false,
    });
  });

  it('alone are not certain', () => {
    expect(suggest({ 1: 'Tabby Velvet' }, [pick('1', 'Matte')]).byFilament.get('1')).toEqual({
      suggestion: { effectId: 'matte' },
      signals: [{ source: 'ai', effectId: 'matte' }],
      certain: false,
    });
  });

  it('may be new: one effect for every filament of that name', () => {
    const { byFilament, newEffects } = suggest({ 1: 'Tabby UV', 2: 'Kitten UV', 3: 'Tom Glow' }, [
      pick('1', 'Photochromic', true),
      pick('2', ' photochromic ', true),
      pick('3', 'Photochromic', true),
    ]);
    expect(newEffects).toEqual([{ key: 'photochromic', name: 'Photochromic' }]);
    expect(byFilament.get('1')).toEqual({
      suggestion: { newEffect: 'photochromic' },
      signals: [{ source: 'ai', newEffect: 'photochromic' }],
      certain: false,
    });
    expect(byFilament.get('2')?.suggestion).toEqual({ newEffect: 'photochromic' });
    expect(byFilament.get('3')).toMatchObject({ suggestion: { effectId: 'glow' }, certain: false });
  });

  it('are dropped when unknown and not marked new, or ordinary; a known word marked new is known', () => {
    const { byFilament, newEffects } = suggest({ 1: 'Tabby', 2: 'Kitten', 3: 'Tom', 4: 'Socks' }, [
      pick('1', 'Sparkly thing'),
      pick('2', 'СВІТНИЙ', true),
      pick('3', 'Ordinary', true),
      pick('4', 'звичайний'),
    ]);
    expect([...byFilament.keys()]).toEqual(['2']);
    expect(byFilament.get('2')?.suggestion).toEqual({ effectId: 'glow' });
    expect(newEffects).toEqual([]);
  });
});
