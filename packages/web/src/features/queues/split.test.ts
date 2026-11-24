import { describe, expect, it } from 'vitest';
import { type SplitPlate, splitByProfile } from './split.ts';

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

  it('of equal splits the higher variant takes the most: 100 laser mice as 33 × x3 and 1 × x1', () => {
    const split = splitByProfile(100, [
      { id: 'x3', profileId: 'tabby', gives: 3, printS: 3 * H },
      { id: 'x2', profileId: 'tabby', gives: 2, printS: 2 * H },
      { id: 'x1', profileId: 'tabby', gives: 1, printS: H },
    ]);
    expect(split[0]?.plates).toEqual([
      { id: 'x3', count: 33 },
      { id: 'x1', count: 1 },
    ]);
  });

  it('nothing left splits into nothing', () => {
    expect(splitByProfile(0, [{ id: 'x10', profileId: 'tabby', gives: 10, printS: H }])).toEqual(
      [],
    );
  });

  it('500 laser mice with x3, x2 and x1 plates on three profiles splits at once', () => {
    const plates = ['tabby', 'kitten', 'ginger'].flatMap((profileId) =>
      [3, 2, 1].map((gives) => ({
        id: `${profileId}-x${gives}`,
        profileId,
        gives,
        printS: gives * H,
      })),
    );
    const started = performance.now();
    const split = splitByProfile(500, plates);
    expect(performance.now() - started).toBeLessThan(100);
    expect(split[0]).toEqual({
      profileId: 'tabby',
      plates: [
        { id: 'tabby-x3', count: 166 },
        { id: 'tabby-x2', count: 1 },
      ],
      parts: 500,
      printS: 500 * H,
    });
  });

  it('picks what a search of every count would pick', () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };
    for (let round = 0; round < 400; round += 1) {
      const plates: SplitPlate[] = Array.from({ length: 1 + random(4) }, (_, i) => ({
        id: `scratching-post-${i}`,
        profileId: random(2) === 0 ? 'tabby' : 'kitten',
        gives: random(7),
        printS: (1 + random(5)) * H,
      }));
      const left = random(40);
      expect(splitByProfile(left, plates), JSON.stringify({ left, plates })).toEqual(
        searchEveryCount(left, plates),
      );
    }
  });
});

/**
 * The rule by brute force: every count of up to three variants per profile; the fewest spare, then
 * the fewest plates, then the most of the higher variant.
 */
function searchEveryCount(left: number, plates: SplitPlate[]) {
  if (left <= 0) return [];
  const profiles = [...new Set(plates.map((plate) => plate.profileId))];
  return profiles.flatMap((profileId) => {
    const own = plates
      .filter((plate) => plate.profileId === profileId && plate.gives > 0)
      .slice(0, 3);
    if (own.length === 0) return [];
    let best: number[] = [];
    let bestScore = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    const counts = own.map(() => 0);
    const visit = (index: number): void => {
      if (index === own.length) {
        const parts = own.reduce((sum, plate, i) => sum + plate.gives * (counts[i] ?? 0), 0);
        if (parts < left) return;
        const score = [parts - left, counts.reduce((sum, count) => sum + count, 0)];
        // Counts go up from the first plate on, so the last of equal splits has the most of it.
        if (
          (score[0] ?? 0) < (bestScore[0] ?? 0) ||
          (score[0] === bestScore[0] && (score[1] ?? 0) <= (bestScore[1] ?? 0))
        ) {
          bestScore = score;
          best = [...counts];
        }
        return;
      }
      for (let count = 0; count <= Math.ceil(left / (own[index]?.gives ?? 1)); count += 1) {
        counts[index] = count;
        visit(index + 1);
      }
      counts[index] = 0;
    };
    visit(0);
    const used = own
      .map((plate, i) => ({ plate, count: best[i] ?? 0 }))
      .filter((entry) => entry.count > 0);
    return [
      {
        profileId,
        plates: used.map(({ plate, count }) => ({ id: plate.id, count })),
        parts: used.reduce((sum, { plate, count }) => sum + count * plate.gives, 0),
        printS: used.reduce((sum, { plate, count }) => sum + count * plate.printS, 0),
      },
    ];
  });
}
