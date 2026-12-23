import {
  type Candidate,
  type CandidateSet,
  candidatesOf,
  orderKey,
  type RowLeft,
} from './candidates.ts';
import type { DecideInput, DecidePrinter } from './model.ts';

/** What the order of a candidate needs of a part its plate makes, and has made or printing. */
interface OrderPart {
  needed: number;
  has: number;
  dates: ReadonlyArray<{ deadline: Date | null; needed: number }>;
}

/** The parts of its order a candidate's plate makes; none for a row outside orders. */
function orderParts({ row, yields }: Candidate, left: RowLeft): OrderPart[] {
  if (row.orderId === null) return [];
  const now = left.get(orderKey(row.orderId));
  return Object.entries(yields).flatMap(([partId, count]) => {
    const order = row.progress[partId]?.order;
    if (order === undefined || count <= 0) return [];
    const { needed, dates = [] } = order;
    return [{ needed, has: needed - (now?.[partId] ?? order.left), dates }];
  });
}

/**
 * The share of its order's need that is made or prints, of the plate's part that has the least of it;
 * null for a row outside orders. It breaks a tie between plates of one order (order dates spec).
 */
export function kitShare(candidate: Candidate, left: RowLeft): number | null {
  const shares = orderParts(candidate, left)
    .filter((part) => part.needed > 0)
    .map((part) => part.has / part.needed);
  return shares.length === 0 ? null : Math.min(...shares);
}

/** The candidates of a printer after the rule of the nearest date. */
export interface ForDate {
  kept: Candidate[];
  /** Those that make nothing their order lacks for its nearest date. */
  dropped: Candidate[];
  /** The date that dropped some, by order id. */
  lackingBy: ReadonlyMap<string, Date>;
}

/** Whether a rule on dates can drop any of the candidates, which all come from one queue. */
export function followsDates(candidates: Candidate[], input: DecideInput): boolean {
  const queueId = candidates[0]?.queueId;
  if (queueId === undefined) return false;
  if ((input.queues.get(queueId)?.schedulerId ?? 'player') !== 'player') return false;
  if (input.groupPick?.get(queueId) === 'least_idle') return false;
  return candidates.some(({ row }) =>
    Object.values(row.progress).some((part) => part.order?.dates !== undefined),
  );
}

/**
 * Drops the candidates of an order that make nothing its nearest date lacks, when another one does
 * (order dates spec). The nearest date is the first for which one of these candidates makes a part
 * the order still lacks, with what prints and what this run gave out counted as made.
 */
export function missingFirst(candidates: Candidate[], input: DecideInput, left: RowLeft): ForDate {
  if (!followsDates(candidates, input))
    return { kept: candidates, dropped: [], lackingBy: new Map() };
  const ranks = new Map<Candidate, number>();
  const nearest = new Map<string, { rank: number; deadline: Date | null }>();
  for (const candidate of candidates) {
    const { orderId } = candidate.row;
    if (orderId === null) continue;
    let rank = Number.POSITIVE_INFINITY;
    let deadline: Date | null = null;
    for (const { has, dates } of orderParts(candidate, left)) {
      const at = dates.findIndex((date) => date.needed > has);
      if (at < 0 || at >= rank) continue;
      rank = at;
      deadline = dates[at]?.deadline ?? null;
    }
    ranks.set(candidate, rank);
    if (rank < (nearest.get(orderId)?.rank ?? Number.POSITIVE_INFINITY)) {
      nearest.set(orderId, { rank, deadline });
    }
  }
  const best = ({ row }: Candidate) =>
    row.orderId === null ? undefined : nearest.get(row.orderId);
  const stays = (candidate: Candidate) => {
    const first = best(candidate);
    return first === undefined || ranks.get(candidate) === first.rank;
  };
  const dropped = candidates.filter((candidate) => !stays(candidate));
  return {
    kept: candidates.filter(stays),
    dropped,
    lackingBy: new Map(
      dropped.flatMap((candidate) => {
        const deadline = best(candidate)?.deadline ?? null;
        return candidate.row.orderId === null || deadline === null
          ? []
          : [[candidate.row.orderId, deadline] as const];
      }),
    ),
  };
}

/** A printer's candidates as the player chooses among them, with what the dates dropped. */
export type PlayerSet = CandidateSet & Omit<ForDate, 'kept'>;

/** `candidatesOf` for the player's choice and its wait: the nearest date of each order goes first. */
export function playerCandidates(
  printer: DecidePrinter,
  input: DecideInput,
  left: RowLeft,
): PlayerSet {
  const set = candidatesOf(printer, input, left);
  const { kept, ...rest } = missingFirst(set.candidates, input, left);
  return { ...set, candidates: kept, ...rest };
}
