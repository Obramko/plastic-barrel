import type { Candidate, RowLeft } from './candidates.ts';
import { kitShare } from './dates.ts';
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
 * yet. Null inside presence with no planned visit after it, and after the last known window; the
 * choice counts the first case as near as its nearest rival (see `distances`).
 */
export function visitDistance(
  readyAt: Date,
  location: DecideLocation,
): { visitAt: Date; distanceS: number } | null {
  const time = readyAt.getTime();
  if (!insidePresence(readyAt, location)) {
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

function insidePresence(at: Date, location: DecideLocation): boolean {
  const time = at.getTime();
  return location.presence.some(
    (window) => window.from.getTime() <= time && time <= window.to.getTime(),
  );
}

/**
 * How far a plate ready at `readyAt` is from a planned visit, for rule 3. A plate that lands in a
 * visit (rule 1) is measured by how long the printer waits for that visit: a plate ready before the
 * visit's time waits until it, one ready after it, while the visit still takes it, waits for nothing
 * (the owner, 9 December: the printer's own idle time). Any other plate is measured by
 * `visitDistance`.
 */
function distanceTo(
  readyAt: Date,
  location: DecideLocation,
): { visitAt: Date; distanceS: number } | null {
  const landed = lands(readyAt, location);
  if (landed === null) return visitDistance(readyAt, location);
  return {
    visitAt: landed.at,
    distanceS: Math.max(0, landed.at.getTime() - readyAt.getTime()) / 1000,
  };
}

/**
 * How far each candidate of `pool` is from a planned visit, for rule 3. A candidate ready inside
 * presence that lands in no visit and has no planned visit after it is as near as the nearest
 * candidate: nothing planned says it is farther, so the order of rows decides between them (rule 4;
 * the owner, 25 November). Null when nothing in the pool can be measured.
 */
function distances(pool: Candidate[], location: DecideLocation): Map<Candidate, number | null> {
  const measured = pool.map(
    (candidate) => [candidate, distanceTo(candidate.readyAt, location)] as const,
  );
  const known = measured.flatMap(([, distance]) => (distance === null ? [] : [distance.distanceS]));
  const nearestS = known.length === 0 ? null : Math.min(...known);
  return new Map(
    measured.map(([candidate, distance]) => [
      candidate,
      distance?.distanceS ?? (insidePresence(candidate.readyAt, location) ? nearestS : null),
    ]),
  );
}

/** Why a variant dropped out of its row's choice (spec 7.3d). */
export type Dropped = 'shorter' | 'ends_without_people';

/**
 * Whether a plate ready at `readyAt` is cleared today (spec 7.3d): ready while someone is here, no
 * later than today's presence end.
 */
export function clearedToday(readyAt: Date, location: DecideLocation): boolean {
  const end = location.presenceEnd;
  return end !== null && readyAt.getTime() <= end.getTime() && insidePresence(readyAt, location);
}

/** How long a candidate prints, from its first layer to its end; cooling is not printing. */
function lengthOf(candidate: Candidate): number {
  return candidate.endsAt.getTime() - candidate.printAt.getTime();
}

/**
 * The variants of `pool` that stand for their rows (spec 7.3d): in a row with a variant cleared
 * today, the longest variants cleared today stand and the row's others drop out, the shorter ones as
 * `shorter` and those ready after people leave as `ends_without_people`. A row with no variant cleared
 * today keeps all of them, and rows never drop each other's variants.
 */
export function standing(
  pool: Candidate[],
  location: DecideLocation,
): { kept: Candidate[]; dropped: Map<Candidate, Dropped> } {
  const rows = new Map<string, Candidate[]>();
  for (const candidate of pool)
    rows.set(candidate.rowId, [...(rows.get(candidate.rowId) ?? []), candidate]);
  const dropped = new Map<Candidate, Dropped>();
  for (const variants of rows.values()) {
    const today = variants.filter((candidate) => clearedToday(candidate.readyAt, location));
    if (today.length === 0) continue;
    const longest = Math.max(...today.map(lengthOf));
    for (const candidate of variants) {
      if (!today.includes(candidate)) dropped.set(candidate, 'ends_without_people');
      else if (lengthOf(candidate) < longest) dropped.set(candidate, 'shorter');
    }
  }
  return { kept: pool.filter((candidate) => !dropped.has(candidate)), dropped };
}

/**
 * The first of tied candidates in the order of rows and variants (rule 4); when it is from an order,
 * the one of that order whose part has the fewest kits made or printing (order dates spec).
 */
function firstOf(ordered: Candidate[], left: RowLeft): Candidate {
  const [first] = ordered;
  if (first === undefined) throw new Error('No candidate to choose from');
  if (first.row.orderId === null) return first;
  let best = first;
  for (const candidate of ordered) {
    if (candidate.row.orderId === first.row.orderId && moreKits(best, candidate, left)) {
      best = candidate;
    }
  }
  return best;
}

/** Whether `one` and `other` are from one order that has more kits of the part `one` makes. */
function moreKits(one: Candidate, other: Candidate, left: RowLeft): boolean {
  if (one.row.orderId === null || one.row.orderId !== other.row.orderId) return false;
  const [a, b] = [kitShare(one, left), kitShare(other, left)];
  return a !== null && b !== null && a > b;
}

/** The nearest of `pool` to a planned visit (rule 3), the order breaking a tie (rule 4). */
function nearest(
  pool: Candidate[],
  location: DecideLocation,
  left: RowLeft,
): {
  chosen: Candidate;
  visitAt: Date | null;
  distanceS: number | null;
  tie: boolean;
  distanceOf: Map<Candidate, number | null>;
} {
  const distanceOf = distances(pool, location);
  const ordered = [...pool].sort(byOrder);
  const known = ordered.filter((candidate) => distanceOf.get(candidate) != null);
  if (known.length === 0) {
    const first = firstOf(ordered, left);
    return { chosen: first, visitAt: null, distanceS: null, tie: ordered.length > 1, distanceOf };
  }
  const minS = Math.min(...known.map((candidate) => distanceOf.get(candidate) ?? Infinity));
  const best = known.filter((candidate) => distanceOf.get(candidate) === minS);
  const first = firstOf(best, left);
  return {
    chosen: first,
    visitAt: distanceTo(first.readyAt, location)?.visitAt ?? null,
    distanceS: minS,
    tie: best.length > 1,
    distanceOf,
  };
}

/**
 * The variant a single ready printer takes from its candidates (spec 7.3 rules 1, 3 and 4): one
 * that lands in a planned visit; else the one that ends nearest a planned visit; on a tie, the order
 * of rows in the group, then of variants in the row, and between plates of one order the part with
 * the fewest kits, with what this run gave out in `left`. Within a row, the longest variant cleared
 * today stands for the row in either case (7.3d). Says which rule decided and why the others lost.
 */
export function chooseOne(
  candidates: Candidate[],
  location: DecideLocation,
  left: RowLeft = new Map(),
): Choice {
  const tied = (candidate: Candidate, chosen: Candidate) =>
    moreKits(candidate, chosen, left) ? 'more_kits_made' : 'later_in_order';
  const landing = candidates.filter((candidate) => lands(candidate.readyAt, location) !== null);
  if (landing.length > 0) {
    const { kept, dropped } = standing(landing, location);
    const pick = nearest(kept, location, left);
    const visitAt = lands(pick.chosen.readyAt, location)?.at ?? null;
    const others = candidates
      .filter((candidate) => candidate !== pick.chosen)
      .sort(byOrder)
      .map((candidate) =>
        lost(
          candidate,
          !landing.includes(candidate)
            ? 'misses_visit'
            : (dropped.get(candidate) ??
                (pick.distanceOf.get(candidate) === pick.distanceS
                  ? tied(candidate, pick.chosen)
                  : 'farther_from_visit')),
        ),
      );
    return { chosen: pick.chosen, rule: 'planned_visit', visitAt, others };
  }
  const { kept, dropped } = standing(candidates, location);
  const pick = nearest(kept, location, left);
  const rule: ChoiceRule = pick.distanceS === null || pick.tie ? 'order' : 'nearest_visit';
  const others = candidates
    .filter((candidate) => candidate !== pick.chosen)
    .sort(byOrder)
    .map((candidate) =>
      lost(
        candidate,
        dropped.get(candidate) ??
          (pick.distanceS !== null && pick.distanceOf.get(candidate) !== pick.distanceS
            ? 'farther_from_visit'
            : tied(candidate, pick.chosen)),
      ),
    );
  return { chosen: pick.chosen, rule, visitAt: pick.visitAt, others };
}
