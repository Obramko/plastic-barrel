import { createContext } from 'react';
import type { Place, PrinterView } from '../../app/api.ts';
import { activeFilters, type FilterFacts, matches, type PrinterListSearch } from './farmFilters.ts';

/** What a place block needs: its name, kind and size. */
export type PlaceGrid = Pick<Place, 'id' | 'name' | 'kind' | 'rows' | 'columns'>;

/**
 * The places to draw, in their order. A printer's place that the list does not have yet (it is still
 * loading) is drawn from the printer's own place, as a rack as large as its printers need.
 */
export function placeGrids(places: Place[], placed: PrinterView[]): PlaceGrid[] {
  const grids = new Map<string, PlaceGrid>(places.map((place) => [place.id, place]));
  const listed = new Set(grids.keys());
  for (const { place } of placed) {
    if (place === null || listed.has(place.id)) continue;
    const known = grids.get(place.id);
    grids.set(place.id, {
      id: place.id,
      name: place.name,
      kind: 'rack',
      rows: Math.max(known?.rows ?? 1, place.row + 1),
      columns: Math.max(known?.columns ?? 1, place.column + 1),
    });
  }
  return [...grids.values()];
}

/** The printers of a place in the order of its cells, row by row; unplaced ones by name. */
export function inCellOrder(printers: PrinterView[]): PrinterView[] {
  return [...printers].sort(
    (a, b) =>
      (a.place?.row ?? 0) - (b.place?.row ?? 0) ||
      (a.place?.column ?? 0) - (b.place?.column ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

export { type PrinterListSearch, walkSearch } from './farmFilters.ts';

/** The context of the page a printer link sits on, so the link can carry it. */
export const ListSearchContext = createContext<PrinterListSearch>({});

/** Every printer in the dashboard's order: places in their order, each by cell row by row, then the unplaced by name. */
export function farmOrder(printers: PrinterView[], places: Place[]): PrinterView[] {
  const placed = printers.filter((printer) => printer.place !== null);
  const unplaced = printers
    .filter((printer) => printer.place === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...placeGrids(places, placed).flatMap((grid) =>
      inCellOrder(placed.filter((printer) => printer.place?.id === grid.id)),
    ),
    ...unplaced,
  ];
}

/**
 * The printers a page walks: `farmOrder` narrowed by the filters. Filters no printer passes narrow
 * nothing, as on the farm page. A current printer that no longer passes keeps its place in the farm's
 * order, so its neighbours stay the filtered ones (farm filters spec {5.3}).
 */
export function walkList(
  printers: PrinterView[],
  places: Place[],
  search: PrinterListSearch,
  facts: FilterFacts,
  current?: string,
): PrinterView[] {
  const all = farmOrder(printers, places);
  if (activeFilters(search) === 0) return all;
  const narrowed = all.filter((printer) => matches(printer, search, facts));
  if (narrowed.length === 0) return all;
  return all.filter((printer) => printer.id === current || matches(printer, search, facts));
}

/**
 * Up to `count` printers before and after `id`, nearest first, wrapping at the ends. Each side stops
 * before it reaches `id` again, so it never holds `id` or one printer twice; in a short list the same
 * printer can be on both sides. An `id` outside the list has no neighbours.
 */
export function around(
  list: readonly PrinterView[],
  id: string,
  count: number,
): { before: PrinterView[]; after: PrinterView[] } {
  const index = list.findIndex((printer) => printer.id === id);
  if (index === -1) return { before: [], after: [] };
  const reach = Math.min(count, list.length - 1);
  const at = (step: number) => list[(index + step + list.length) % list.length] as PrinterView;
  const steps = Array.from({ length: reach }, (_, step) => step + 1);
  return { before: steps.map((step) => at(-step)), after: steps.map((step) => at(step)) };
}

/**
 * Where to go when `id` left the list: the first printer that followed it in `previous` and is still in
 * `next`, wrapping; the first of `next` when none is; null when `next` is empty (spec 3).
 */
export function successor(
  previous: readonly string[],
  next: readonly string[],
  id: string,
): string | null {
  const index = previous.indexOf(id);
  const followers = [...previous.slice(index + 1), ...previous.slice(0, Math.max(index, 0))];
  return followers.find((other) => next.includes(other)) ?? next[0] ?? null;
}
