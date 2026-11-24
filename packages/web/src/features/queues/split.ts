/** One plate of a row on a profile: how many parts it gives and how long it prints. */
export interface SplitPlate {
  id: string;
  profileId: string;
  gives: number;
  printS: number;
}

/** How a count of parts splits into a profile's plates. */
export interface Split {
  profileId: string;
  plates: Array<{ id: string; count: number }>;
  parts: number;
  printS: number;
}

/**
 * How `left` parts split into the plates of each profile (owner, 24 November): the fewest spare
 * parts first, then the fewest plates, then the earlier variant. Up to three variants per profile are
 * tried in full; others take what the first ones leave.
 */
export function splitByProfile(left: number, plates: SplitPlate[]): Split[] {
  if (left <= 0) return [];
  const profiles = [...new Set(plates.map((plate) => plate.profileId))];
  return profiles.flatMap((profileId) => {
    const own = plates
      .filter((plate) => plate.profileId === profileId && plate.gives > 0)
      .slice(0, 3);
    if (own.length === 0) return [];
    const counts = fewestPlates(
      left,
      own.map((plate) => plate.gives),
    );
    const used = own
      .map((plate, i) => ({ plate, count: counts[i] ?? 0 }))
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

/**
 * How many of each plate make at least `left` parts with the fewest spare, then the fewest plates;
 * of those, the one with the most of the first plate, then of the second, and so on. Counted as
 * change is counted from coins, in steps of one part, instead of trying every count of every plate:
 * the fewest spare is always under the largest plate's yield, so no total past that matters.
 */
function fewestPlates(left: number, gives: number[]): number[] {
  const top = left + Math.max(...gives) - 1;
  // fewest[i][t]: the fewest plates from the i-th on that make exactly t parts.
  const fewest: number[][] = [Array.from({ length: top + 1 }, (_, t) => (t === 0 ? 0 : Infinity))];
  for (let i = gives.length - 1; i >= 0; i -= 1) {
    const after = fewest[0] as number[];
    const give = gives[i] as number;
    const here = [...after];
    for (let t = give; t <= top; t += 1) {
      here[t] = Math.min(here[t] as number, (here[t - give] as number) + 1);
    }
    fewest.unshift(here);
  }
  const all = fewest[0] as number[];
  let total = left;
  while (total < top && all[total] === Infinity) total += 1;
  let plateCount = all[total] as number;
  return gives.map((give, i) => {
    const rest = fewest[i + 1] as number[];
    let count = Math.floor(total / give);
    while (rest[total - count * give] !== plateCount - count) count -= 1;
    total -= count * give;
    plateCount -= count;
    return count;
  });
}
