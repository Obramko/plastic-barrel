import type { StartDecision } from './queries.ts';

type Suggestion = NonNullable<StartDecision['unmappedSlots'][number]['suggestion']>;

/** What a waiting start's dialog does with the links proposed for its new filament profiles. */
export interface StartLinks {
  /** The links to offer, one entry per profile. */
  offered: Array<Suggestion & { filamentProfileId: string }>;
  /** The proposals the loaded filament is not in: a start would print with another filament. */
  mismatched: Array<Suggestion & { tool: number | null }>;
  /** The loaded filament of each of those profiles, for a person who links it alone. */
  loadedOnly: Array<{ filamentProfileId: string; filamentIds: string[] }>;
  /** The loaded filament of each profile that is linked to others only, with its name. */
  notLinked: Array<{ filamentProfileId: string; filamentIds: string[]; filamentName: string }>;
}

/**
 * Sorts the links proposed for a start's unlinked profiles. The filament a head prints first is on it
 * now: the slot of the head's own number, or the first slot on a printer with one. Its proposal is
 * offered only when it holds that filament, and neither offered nor warned about for a spool entered
 * by hand or none. A mismatch names the head on a plate that several print.
 */
export function startLinks(start: StartDecision): StartLinks {
  const offered = new Map<string, StartLinks['offered'][number]>();
  const mismatched: StartLinks['mismatched'] = [];
  const loadedOnly: StartLinks['loadedOnly'] = [];
  for (const { slot, tool = null, filamentProfileId, suggestion } of start.unmappedSlots) {
    if (suggestion == null) continue;
    if (slot === (tool ?? 0)) {
      const head = start.loadedTools?.find((one) => one.tool === tool);
      const loaded = (head === undefined ? start.loadedSpool : head.spool)?.filamentId ?? null;
      if (loaded === null) continue;
      if (!suggestion.filamentIds.includes(loaded)) {
        mismatched.push({ ...suggestion, tool: head?.tool ?? null });
        loadedOnly.push({ filamentProfileId, filamentIds: [loaded] });
        continue;
      }
    }
    offered.set(filamentProfileId, { filamentProfileId, ...suggestion });
  }
  const notLinked = (start.notLinkedSlots ?? []).flatMap(
    ({ filamentProfileId, filamentId, filamentName }) =>
      filamentId === null || filamentName === null
        ? []
        : [{ filamentProfileId, filamentIds: [filamentId], filamentName }],
  );
  return { offered: [...offered.values()], mismatched, loadedOnly, notLinked };
}
