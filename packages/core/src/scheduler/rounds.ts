import type { Presence, Round, RoundValues } from './model.ts';

/** What `roundsFor` builds the rounds of one location from (scheduler spec 4.3 to 4.8). */
export interface RoundsInput {
  /** The presence at one location, people and staffed hours alike. */
  presence: Presence[];
  farmValues: RoundValues;
  /** Each person's own round values, by user id; a value they leave out is the farm's. */
  people: Record<string, Partial<RoundValues>>;
  /** Predicted finishes, cooling included; rounds follow them. */
  finishes: Date[];
  /** The last visit at the location, or null when none is known. */
  lastVisitAt: Date | null;
  now: Date;
  /** Stretches that begin later than this after `now` are left out; all of them when absent. */
  horizonS?: number;
}

interface Span {
  from: number;
  to: number;
}

/** Merges overlapping or touching stretches of anyone into the times someone is there. */
function presenceUnion(presence: Presence[]): Span[] {
  const merged: Span[] = [];
  const sorted = [...presence].sort((a, b) => a.from.getTime() - b.from.getTime());
  for (const stretch of sorted) {
    const last = merged.at(-1);
    const from = stretch.from.getTime();
    const to = stretch.to.getTime();
    if (last !== undefined && from <= last.to) last.to = Math.max(last.to, to);
    else merged.push({ from, to });
  }
  return merged;
}

/** Whether a presence stretch holds `at`, both ends included. */
function covers(stretch: Presence, at: number): boolean {
  return stretch.from.getTime() <= at && at <= stretch.to.getTime();
}

/**
 * The round values in force at `at` (scheduler spec 4.6): those of the person with the smallest
 * minimum interval among the people present, the larger tolerance breaking a tie. A person's own
 * values replace the farm's value by value; the staffed hours (presence of nobody in particular)
 * and nobody present mean the farm's values.
 */
export function valuesInForce(
  input: Pick<RoundsInput, 'presence' | 'farmValues' | 'people'>,
  at: Date,
): RoundValues {
  const time = at.getTime();
  const present = new Set(
    input.presence.filter((stretch) => covers(stretch, time)).map((stretch) => stretch.userId),
  );
  const candidates = [...present].map((userId) =>
    userId === null ? input.farmValues : { ...input.farmValues, ...input.people[userId] },
  );
  const [values] = candidates.sort(
    (a, b) => a.intervalS - b.intervalS || b.toleranceS - a.toleranceS,
  );
  return values ?? input.farmValues;
}

/**
 * The rounds of one location (scheduler spec 4.3 to 4.8). Stretches that overlap or touch merge
 * first, so two people on site at once make one set of rounds. The first round of a merged stretch
 * is at its start and the last at its end. Between them rounds follow the predicted finishes: a
 * finish within the tolerance of a round joins it; a later one gets a round when it ends, but no
 * earlier than the minimum interval in force after the round before. A stretch shorter than the
 * interval is one round that lasts the whole stretch. Separate stretches need no interval between
 * them. Each round lists the people present when it begins; the staffed hours list nobody (H33).
 *
 * Stretches that ended before `now` are gone. A stretch under way starts at `now`; when the last
 * visit lies inside it, its first round is at `lastVisitAt` plus the interval in force, or `now` if
 * that is later, and never after the stretch's end (H24).
 */
export function roundsFor(input: RoundsInput): Round[] {
  const now = input.now.getTime();
  const horizon =
    input.horizonS === undefined ? Number.POSITIVE_INFINITY : now + input.horizonS * 1000;
  const lastVisit = input.lastVisitAt?.getTime() ?? null;
  const present = (at: number) => [
    ...new Set(
      input.presence.flatMap((stretch) =>
        covers(stretch, at) && stretch.userId !== null ? [stretch.userId] : [],
      ),
    ),
  ];
  const locationAt = (at: number) =>
    (input.presence.find((stretch) => covers(stretch, at)) ?? input.presence[0])?.locationId ?? '';
  const inForce = (at: number) => {
    const { intervalS, toleranceS } = valuesInForce(input, new Date(at));
    return { intervalMs: intervalS * 1000, toleranceMs: toleranceS * 1000 };
  };
  // Every interval anyone may bring: a round may come once any of them has passed.
  const intervals = [
    input.farmValues.intervalS,
    ...Object.values(input.people).map((values) => values.intervalS ?? input.farmValues.intervalS),
  ].map((intervalS) => intervalS * 1000);
  // A print with no estimate has no end to plan around, and a NaN would disorder the sort.
  const finishes = input.finishes
    .map((end) => end.getTime())
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const starts = input.presence.map((stretch) => stretch.from.getTime());
  const make = (at: number, latestAt: number): Round => ({
    locationId: locationAt(at),
    at: new Date(at),
    latestAt: new Date(latestAt),
    userIds: present(at),
  });

  const rounds: Round[] = [];
  for (const stretch of presenceUnion(input.presence)) {
    if (stretch.to < now || stretch.from > horizon) continue;
    let first = Math.max(stretch.from, now);
    if (lastVisit !== null && stretch.from <= lastVisit && lastVisit <= stretch.to) {
      first = Math.min(Math.max(now, lastVisit + inForce(lastVisit).intervalMs), stretch.to);
    }
    if (stretch.to - first < inForce(first).intervalMs) {
      rounds.push(make(first, stretch.to));
      continue;
    }
    const round = (at: number) => make(at, Math.min(at + inForce(at).toleranceMs, stretch.to));
    const inside = [round(first)];
    for (const end of finishes) {
      const last = inside.at(-1) as Round;
      const lastAt = last.at.getTime();
      // Finishes before the stretch wait for its first round; later ones join or open a round.
      if (end <= last.latestAt.getTime() || end > stretch.to) continue;
      // The earliest time the interval in force then allows: it may change where people come or
      // where someone with another interval is present.
      const at = [...intervals.map((interval) => lastAt + interval), ...starts]
        .map((candidate) => Math.max(candidate, end))
        .filter(
          (candidate) =>
            candidate > lastAt &&
            candidate < stretch.to &&
            candidate - lastAt >= inForce(candidate).intervalMs,
        )
        .sort((a, b) => a - b)[0];
      if (at !== undefined) inside.push(round(at));
    }
    rounds.push(...inside);
    if ((inside.at(-1) as Round).at.getTime() < stretch.to)
      rounds.push(make(stretch.to, stretch.to));
  }
  return rounds;
}

/** The index of the round that clears a print ending at `endsAt`, or -1 after the last round. */
export function roundIndexFor(endsAt: Date, rounds: Round[]): number {
  return rounds.findIndex((round) => round.latestAt.getTime() >= endsAt.getTime());
}

/** When a print ending at `endsAt` is cleared, or null when it ends after the last known round. */
export function clearAt(endsAt: Date, rounds: Round[]): Date | null {
  const round = rounds[roundIndexFor(endsAt, rounds)];
  return round === undefined ? null : new Date(Math.max(round.at.getTime(), endsAt.getTime()));
}

/** Something a person does at a printer during a round (scheduler spec 4.13, H13). */
export interface WalkAction {
  printerId: string;
  kind: 'clear' | 'spool_change';
  /** When the printer needs the person: its print ended and cooled, or it paused for a spool. */
  readyAt: Date;
}

/**
 * The walk of a round (scheduler spec 4.13, H13): its actions in the order the printers become
 * ready, each done at the round's start, or when its printer is ready if that is later, plus the
 * longest times of the actions before it and its own. Start planning uses these longest times, so
 * it never promises a start too early.
 */
export function walk(
  round: Round,
  actions: WalkAction[],
  values: RoundValues,
): Array<WalkAction & { doneAt: Date }> {
  let cursor = round.at.getTime();
  return [...actions]
    .sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime())
    .map((action) => {
      const durationS = action.kind === 'clear' ? values.clearMaxS : values.spoolChangeMaxS;
      cursor = Math.max(cursor, action.readyAt.getTime()) + durationS * 1000;
      return { ...action, doneAt: new Date(cursor) };
    });
}
