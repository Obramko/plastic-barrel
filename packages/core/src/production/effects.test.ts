import { describe, expect, it } from 'vitest';
import { colourWithEffect, effectName, effectWords } from './effects.ts';

describe('effectName', () => {
  it('shows a built-in effect in the reader’s language until a person names it', () => {
    expect(effectName({ builtin: 'glow', name: null }, 'uk')).toBe('Світний');
    expect(effectName({ builtin: 'glow', name: null }, 'en')).toBe('Glow');
    expect(effectName({ builtin: 'glow', name: 'Night light' }, 'uk')).toBe('Night light');
    expect(effectName({ builtin: null, name: 'Photochromic' }, 'uk')).toBe('Photochromic');
  });
});

describe('effectWords', () => {
  it('counts the built-in names of both languages while nobody renamed the effect', () => {
    expect(effectWords({ builtin: 'glow', name: null, otherNames: ['glow', 'luminous'] })).toEqual([
      'Glow',
      'Світний',
      'luminous',
    ]);
    expect(effectWords({ builtin: 'glow', name: 'Night light', otherNames: ['glow'] })).toEqual([
      'Night light',
      'glow',
    ]);
  });
});

describe('colourWithEffect', () => {
  it('puts the effect after the colour', () => {
    expect(colourWithEffect('Orange', 'Glow')).toBe('Orange · Glow');
    expect(colourWithEffect('Orange', null)).toBe('Orange');
  });
});
