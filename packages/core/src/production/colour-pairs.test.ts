import { describe, expect, it } from 'vitest';
import { pairColours } from './colour-pairs.ts';

const colours = (...names: string[]) => names.map((name) => ({ id: name, name }));

describe('pairColours', () => {
  it('pairs by name whatever the case, and the rest in order', () => {
    const pairs = pairColours(colours('Ears', 'nose', 'tail'), colours('body', 'ears', 'paws'));
    expect(Object.fromEntries(pairs ?? [])).toEqual({ Ears: 'ears', nose: 'body', tail: 'paws' });
  });

  it('pairs the only colours of two parts, named or not', () => {
    expect(Object.fromEntries(pairColours(colours(''), colours('body')) ?? [])).toEqual({
      '': 'body',
    });
  });

  it('is null for parts with different numbers of colours', () => {
    expect(pairColours(colours('body'), colours('body', 'ears'))).toBeNull();
  });
});
