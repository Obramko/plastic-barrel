import type { Candidate } from './candidates.ts';
import type { ChoiceRule, DecideLocation, LostCandidate, PlannedVisitTime } from './model.ts';

/**
 * The planned visit a plate ready at `readyAt` lands in (spec 7.3 rule 1): one that takes its ready
 * time, from the visit tolerance before the visit opens to the last ready time it can take. Null
 * when none does. A plate ready while nobody is there lands only by its own ready time; being
 * cleared at the next window's first visit is rule 3's case.
 */
export function lands(readyAt: Date, location: DecideLocation): PlannedVisitTime | null {
  const time = readyAt.getTime();
  return (
    location.visits.find(
      (visit) =>
        visit.opensAt.getTime() - location.toleranceS * 1000 <= time &&
        time <= visit.latestAt.getTime(),
    ) ?? null
  );
}

/**
 * How far a plate ready at `readyAt` is from the planned visit that would clear it (spec 7.3 rule
 * 3): the first one at or after its ready time. For a plate ready while nobody is there, that is
 * the first visit of the next presence window, or that window's start when none is planned there
 * yet. Null inside presence with no planned visit after it, and after the last known window.
 */
export function visitDistance(
  readyAt: Date,
  location: DecideLocation,
): { visitAt: Date; distanceS: number } | null {
  const time = readyAt.getTime();
  const inside = location.presence.some(
    (window) => window.from.getTime() <= time && time <= window.to.getTime(),
  );
  if (!inside) {
    const next = location.presence.find((window) => window.from.getTime() > time);
    if (next === undefined) return null;
    const from = next.from.getTime();
    const to = next.to.getTime();
    const first = location.visits.find((visit) => {
      const at = visit.at.getTime();
      return at >= from && at <= to;
    });
    const visitAt = first?.at ?? next.from;
    return { visitAt, distanceS: (visitAt.getTime() - time) / 1000 };
  }
  const after = location.visits.find((visit) => visit.at.getTime() >= time);
  return after === undefined
    ? null
    : { visitAt: after.at, distanceS: (after.at.getTime() - time) / 1000 };
}

export interface Choice {
  chosen: Candidate;
  rule: ChoiceRule;
  /** The visit it lands in or is nearest to; null when none is planned. */
  visitAt: Date | null;
  others: LostCandidate[];
}

const byOrder = (a: Candidate, b: Candidate) =>
  a.rowIndex - b.rowIndex || a.variantIndex - b.variantIndex;

function lost(candidate: Candidate, why: LostCandidate['why']): LostCandidate {
  return {
    rowId: candidate.rowId,
    plateId: candidate.plateId,
    readyAt: candidate.readyAt,
    why,
  };
}

/** The nearest of `pool` to a planned visit (rule 3), the order breaking a tie (rule 4). */
function nearest(
  pool: Candidate[],
  location: DecideLocation,
): { chosen: Candidate; visitAt: Date | null; distanceS: number | null; tie: boolean } {
  const measured = [...pool]
    .sort(byOrder)
    .map((candidate) => ({ candidate, distance: visitDistance(candidate.readyAt, location) }));
  const known = measured.filter((entry) => entry.distance !== null);
  if (known.length === 0) {
    const [first] = measured;
    if (first === undefined) throw new Error('No candidate to choose from');
    return { chosen: first.candidate, visitAt: null, distanceS: null, tie: measured.length > 1 };
  }
  const minS = Math.min(...known.map((entry) => entry.distance?.distanceS ?? Infinity));
  const best = known.filter((entry) => entry.distance?.distanceS === minS);
  const [first] = best;
  if (first === undefined) throw new Error('No candidate to choose from');
  return {
    chosen: first.candidate,
    visitAt: first.distance?.visitAt ?? null,
    distanceS: minS,
    tie: best.length > 1,
  };
}

/**
 * The variant a single ready printer takes from its candidates (spec 7.3 rules 1, 3 and 4): one
 * that lands in a planned visit; else the one that ends nearest a planned visit; on a tie, the order
 * of rows in the group, then of variants in the row. Says which rule decided and why the others
 * lost.
 */
export function chooseOne(candidates: Candidate[], location: DecideLocation): Choice {
  const landing = candidates.filter((candidate) => lands(candidate.readyAt, location) !== null);
  if (landing.length > 0) {
    const pick = nearest(landing, location);
    const visitAt = lands(pick.chosen.readyAt, location)?.at ?? null;
    const others = candidates
      .filter((candidate) => candidate !== pick.chosen)
      .sort(byOrder)
      .map((candidate) =>
        lost(
          candidate,
          !landing.includes(candidate)
            ? 'misses_visit'
            : visitDistance(candidate.readyAt, location)?.distanceS === pick.distanceS
              ? 'later_in_order'
              : 'farther_from_visit',
        ),
      );
    return { chosen: pick.chosen, rule: 'planned_visit', visitAt, others };
  }
  const pick = nearest(candidates, location);
  const rule: ChoiceRule = pick.distanceS === null || pick.tie ? 'order' : 'nearest_visit';
  const others = candidates
    .filter((candidate) => candidate !== pick.chosen)
    .sort(byOrder)
    .map((candidate) =>
      lost(
        candidate,
        pick.distanceS !== null &&
          visitDistance(candidate.readyAt, location)?.distanceS !== pick.distanceS
          ? 'farther_from_visit'
          : 'later_in_order',
      ),
    );
  return { chosen: pick.chosen, rule, visitAt: pick.visitAt, others };
}
