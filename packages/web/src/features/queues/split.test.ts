import { describe, expect, it } from 'vitest';
import { splitByProfile } from './split.ts';

const H = 3600;

describe('splitByProfile', () => {
  it('26 wand handles: 2 × x10 and 1 × x6 on Tabby 250, 4 × x8 on Kitten 180', () => {
    const split = splitByProfile(26, [
      { id: 'x10', profileId: 'tabby', gives: 10, printS: 4 * H + 600 },
      { id: 'x6', profileId: 'tabby', gives: 6, printS: 2.5 * H },
      { id: 'x8', profileId: 'kitten', gives: 8, printS: 3 * H + 40 * 60 },
    ]);
    expect(split).toEqual([
      {
        profileId: 'tabby',
        plates: [
          { id: 'x10', count: 2 },
          { id: 'x6', count: 1 },
        ],
        parts: 26,
        printS: 2 * (4 * H + 600) + 2.5 * H,
      },
      {
        profileId: 'kitten',
        plates: [{ id: 'x8', count: 4 }],
        parts: 32,
        printS: 4 * (3 * H + 40 * 60),
      },
    ]);
  });

  it('nothing left splits into nothing', () => {
    expect(splitByProfile(0, [{ id: 'x10', profileId: 'tabby', gives: 10, printS: H }])).toEqual(
      [],
    );
  });
});
