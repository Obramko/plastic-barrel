import type { Placement } from '@plastic-barrel/nest';

/** The highest count a search for "as many as fit" aims at. */
export const MOST = 1000;

/** What the searches for one group on one printer have found so far. */
export interface Found {
  /** The placements of every count that has a bed. */
  beds: ReadonlyMap<number, readonly Placement[]>;
  /** The largest of them; 0 for none. */
  most: number;
  /** The highest count that is not looked for again, because a search ended or a person stopped it. */
  aimed: number;
  /** The highest count a search looked for to its end; a higher one may still fit. */
  tried: number;
}

export const NOTHING: Found = { beds: new Map(), most: 0, aimed: 0, tried: 0 };

export interface Wanted {
  counts: readonly number[];
  /** Also as many as fit. */
  most: boolean;
}

/**
 * What is still to be searched for: `counts` without a bed that may have one, and how far to climb,
 * 0 for not at all. Null when nothing is.
 */
export function missing(found: Found, wanted: Wanted): { counts: number[]; upTo: number } | null {
  const counts = wanted.counts.filter(
    (count) => !found.beds.has(count) && (count < found.most || count > found.aimed),
  );
  const aim = wanted.most ? MOST : Math.max(0, ...counts.filter((count) => count > found.most));
  const upTo = aim > found.aimed ? aim : 0;
  return counts.length === 0 && upTo === 0 ? null : { counts, upTo };
}

/** The beds a project gets, by count: the wanted ones that fit and the largest when it is wanted. */
export function bedsOf(found: Found, wanted: Wanted): number[] {
  const counts = wanted.counts.filter((count) => found.beds.has(count));
  if (wanted.most && found.most > 0) counts.push(found.most);
  return [...new Set(counts)].sort((a, b) => a - b);
}

/**
 * The wanted counts that get no bed: `tooMany` were looked for to the end and do not fit,
 * `unfinished` may fit, but a person stopped the search first.
 */
export function leftOut(found: Found, wanted: Wanted): { tooMany: number[]; unfinished: number[] } {
  const out = wanted.counts
    .filter((count) => count > found.most && count <= found.aimed)
    .sort((a, b) => a - b);
  return {
    tooMany: out.filter((count) => count <= found.tried),
    unfinished: out.filter((count) => count > found.tried),
  };
}
