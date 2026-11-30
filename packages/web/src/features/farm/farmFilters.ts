import type { Place, PrinterView } from '../../app/api.ts';
import type { LegendKey } from './status.ts';

/** The state filter's groups, in the order the filter lists them (farm filters spec {2.2}). */
export const STATE_GROUPS = [
  'printing',
  'paused',
  'finished',
  'idle',
  'check',
  'error',
  'out_of_service',
  'offline',
] as const;
export type StateGroup = (typeof STATE_GROUPS)[number];

const GROUP_OF: Record<LegendKey, StateGroup> = {
  printing: 'printing',
  heating: 'printing',
  measuring_bed: 'printing',
  cooling: 'printing',
  overrun: 'printing',
  paused: 'paused',
  no_filament: 'paused',
  filament_stuck: 'paused',
  finished: 'finished',
  idle: 'idle',
  check: 'check',
  stray_heat: 'check',
  error: 'error',
  out_of_service: 'out_of_service',
  offline: 'offline',
};

/** The group a tile state falls in. */
export function stateGroup(key: LegendKey): StateGroup {
  return GROUP_OF[key];
}

/** The place or model value that stands for "none": a printer without a place or a profile. */
export const NONE = 'none';

/**
 * The page context that narrows the places and the walk (farm filters spec {4.1}): a place, a
 * location or `none`; a model or `none`; the ticked state groups as a comma list; a tag.
 */
export interface PrinterListSearch {
  place?: string;
  model?: string;
  state?: string;
  tag?: string;
}

/** What a filter needs to know about a printer beyond its view. */
export interface FilterFacts {
  /** The printer's model id, or null without a profile or while the profiles load. */
  modelOf: (printer: PrinterView) => string | null;
  groupOf: (printer: PrinterView) => StateGroup;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 ? value : undefined;
}

/** The ticked groups of a `state` value, known ones only, once each, in the filter's order. */
export function stateList(value: string | undefined): StateGroup[] {
  if (value === undefined) return [];
  const ticked = new Set(value.split(','));
  return STATE_GROUPS.filter((group) => ticked.has(group));
}

/** Keeps the four filters of an address in their sensible forms, and nothing else. */
export function walkSearch(search: Record<string, unknown>): PrinterListSearch {
  const place = text(search.place);
  const model = text(search.model);
  const state = stateList(text(search.state)).join(',');
  const tag = text(search.tag);
  return {
    ...(place === undefined ? {} : { place }),
    ...(model === undefined ? {} : { model }),
    ...(state === '' ? {} : { state }),
    ...(tag === undefined ? {} : { tag }),
  };
}

/** How many filters are in use; the state filter counts once however many states it holds. */
export function activeFilters(search: PrinterListSearch): number {
  return [search.place, search.model, search.state, search.tag].filter(
    (value) => value !== undefined,
  ).length;
}

/** Whether a printer passes every filter in use. */
export function matches(
  printer: PrinterView,
  search: PrinterListSearch,
  facts: FilterFacts,
): boolean {
  const { place, model, state, tag } = search;
  if (place !== undefined) {
    const here =
      place === NONE
        ? printer.place === null
        : printer.place?.id === place || printer.location.id === place;
    if (!here) return false;
  }
  if (model !== undefined && (facts.modelOf(printer) ?? NONE) !== model) return false;
  if (state !== undefined && !stateList(state).includes(facts.groupOf(printer))) return false;
  if (tag !== undefined && !printer.tags.includes(tag)) return false;
  return true;
}

/**
 * The filters that still name something on the farm: a deleted place, a model no printer has any
 * more or a removed tag is dropped, and the rest still apply (spec {4.1}). A place with no printer
 * stays, as the place filter offers it.
 */
export function liveSearch(
  search: PrinterListSearch,
  printers: readonly PrinterView[],
  places: readonly Place[],
  facts: FilterFacts,
): PrinterListSearch {
  const { place, model, state, tag } = search;
  const placeLives =
    place !== undefined &&
    (place === NONE
      ? printers.some((printer) => printer.place === null)
      : places.some((known) => known.id === place || known.locationId === place) ||
        printers.some((printer) => printer.place?.id === place || printer.location.id === place));
  const modelLives =
    model !== undefined && printers.some((printer) => (facts.modelOf(printer) ?? NONE) === model);
  const tagLives = tag !== undefined && printers.some((printer) => printer.tags.includes(tag));
  return {
    ...(placeLives ? { place } : {}),
    ...(modelLives ? { model } : {}),
    ...(state === undefined ? {} : { state }),
    ...(tagLives ? { tag } : {}),
  };
}

/** Each state group's printers, counted with the other filters in use (spec {2.2}). */
export function stateCounts(
  printers: readonly PrinterView[],
  search: PrinterListSearch,
  facts: FilterFacts,
): Map<StateGroup, number> {
  const { state: _state, ...others } = search;
  const counts = new Map<StateGroup, number>(STATE_GROUPS.map((group) => [group, 0]));
  for (const printer of printers) {
    if (!matches(printer, others, facts)) continue;
    const group = facts.groupOf(printer);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return counts;
}
