import type { StartDecision } from './queries.ts';

type Suggestion = NonNullable<StartDecision['unmappedSlots'][number]['suggestion']>;

/** What a waiting start's dialog does with the links proposed for its new filament profiles. */
export interface StartLinks {
  /** The links to offer, one entry per profile. */
  offered: Array<Suggestion & { filamentProfileId: string }>;
  /** The proposals the loaded filament is not in: a start would print with another filament. */
  mismatched: Suggestion[];
}

/**
 * Sorts the links proposed for a start's unlinked profiles. The loaded spool is the first slot's, as
 * the farm knows only that one for sure: its proposal is offered only when it holds the loaded
 * filament, and neither offered nor warned about for a spool entered by hand or none.
 */
export function startLinks(start: StartDecision): StartLinks {
  const loaded = start.loadedSpool?.filamentId ?? null;
  const offered = new Map<string, StartLinks['offered'][number]>();
  const mismatched: Suggestion[] = [];
  for (const { slot, filamentProfileId, suggestion } of start.unmappedSlots) {
    if (suggestion == null) continue;
    if (slot === 0 && loaded === null) continue;
    if (slot === 0 && loaded !== null && !suggestion.filamentIds.includes(loaded)) {
      mismatched.push(suggestion);
    } else {
      offered.set(filamentProfileId, { filamentProfileId, ...suggestion });
    }
  }
  return { offered: [...offered.values()], mismatched };
}
