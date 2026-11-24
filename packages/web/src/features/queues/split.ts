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
    let best: Array<{ id: string; count: number }> | null = null;
    let bestScore: [number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    const limits = own.map((plate) => Math.ceil(left / plate.gives));
    const counts = own.map(() => 0);
    const visit = (index: number): void => {
      if (index === own.length) {
        const parts = own.reduce((sum, plate, i) => sum + plate.gives * (counts[i] ?? 0), 0);
        if (parts < left) return;
        const plateCount = counts.reduce((sum, count) => sum + count, 0);
        const score: [number, number] = [parts - left, plateCount];
        if (score[0] < bestScore[0] || (score[0] === bestScore[0] && score[1] < bestScore[1])) {
          bestScore = score;
          best = own.map((plate, i) => ({ id: plate.id, count: counts[i] ?? 0 }));
        }
        return;
      }
      for (let count = 0; count <= (limits[index] ?? 0); count += 1) {
        counts[index] = count;
        visit(index + 1);
      }
      counts[index] = 0;
    };
    visit(0);
    const chosen = (best ?? []) as Array<{ id: string; count: number }>;
    const used = chosen.filter((entry) => entry.count > 0);
    return [
      {
        profileId,
        plates: used,
        parts: used.reduce(
          (sum, entry) => sum + entry.count * (own.find((p) => p.id === entry.id)?.gives ?? 0),
          0,
        ),
        printS: used.reduce(
          (sum, entry) => sum + entry.count * (own.find((p) => p.id === entry.id)?.printS ?? 0),
          0,
        ),
      },
    ];
  });
}
