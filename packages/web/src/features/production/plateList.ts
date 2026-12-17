import { shownVersion } from './currentVersion.ts';
import type { FilamentProfile, Order, Plate } from './queries.ts';

export type PlateSortKey = 'name' | 'printed' | 'time';
export type SortDirection = 'asc' | 'desc';
export interface PlateSort {
  key: PlateSortKey;
  direction: SortDirection;
}

/** What the plates page shows: the filters, the folder open and the order. */
export interface PlateQuery {
  /** Part of the name, any case; empty takes every name. */
  search: string;
  /** A material such as `PLA`; empty takes every material. */
  material: string;
  /** Only plates whose newest version yields a part an active order still needs. */
  needed: boolean;
  /** Archived plates only, or active ones only. */
  archived: boolean;
  /** The printer profile's folder; null for every profile. */
  profileId: string | null;
  sort: PlateSort;
}

/** A plate with what the list shows of it, worked out once. */
export interface ListedPlate {
  plate: Plate;
  newest: Plate['versions'][number] | undefined;
  thumbnailUrl: string | null;
  printS: number | null;
  materials: string[];
}

/** The time the farm counts with for the plate's current version: its finished prints, else the slicer's. */
export function printSeconds(plate: Plate): number | null {
  const shown = shownVersion(plate);
  return shown?.historyS ?? shown?.durationS ?? null;
}

/** The newest version's picture, else the newest earlier one that has one. */
export function plateThumbnail(plate: Plate): string | null {
  return plate.versions.findLast((version) => version.thumbnailUrl != null)?.thumbnailUrl ?? null;
}

/** The materials the current version's slots take, by name. */
export function materialsOf(plate: Plate, profiles: readonly FilamentProfile[]): string[] {
  const ids = new Set(shownVersion(plate)?.slots.map((slot) => slot.filamentProfileId) ?? []);
  const materials = profiles
    .filter((profile) => ids.has(profile.id))
    .map((profile) => profile.material);
  return [...new Set(materials)].sort((a, b) => a.localeCompare(b));
}

/** Parts the active orders still need, by part id; parts with nothing left are left out. */
export function neededParts(orders: readonly Order[]): Map<string, number> {
  const needed = new Map<string, number>();
  for (const order of orders) {
    if (order.state !== 'active') continue;
    for (const [partId, count] of Object.entries(order.demand)) {
      if (count > 0) needed.set(partId, (needed.get(partId) ?? 0) + count);
    }
  }
  return needed;
}

/** Puts unknown values last whichever way the list runs. */
function compareKnown(a: number | null, b: number | null, direction: SortDirection): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return direction === 'asc' ? a - b : b - a;
}

/** The plates that fit the query, in its order; the folder is applied too. */
export function selectPlates(
  plates: readonly Plate[],
  query: PlateQuery,
  context: { filamentProfiles: readonly FilamentProfile[]; needed: ReadonlyMap<string, number> },
): ListedPlate[] {
  const needle = query.search.trim().toLocaleLowerCase();
  const listed = plates
    .filter(
      (plate) =>
        plate.archived === query.archived &&
        (query.profileId === null || plate.printerProfileId === query.profileId) &&
        (needle === '' || plate.name.toLocaleLowerCase().includes(needle)),
    )
    .map(
      (plate): ListedPlate => ({
        plate,
        newest: shownVersion(plate),
        thumbnailUrl: plateThumbnail(plate),
        printS: printSeconds(plate),
        materials: materialsOf(plate, context.filamentProfiles),
      }),
    )
    .filter(
      (entry) =>
        (query.material === '' || entry.materials.includes(query.material)) &&
        (!query.needed ||
          Object.keys(entry.newest?.yields ?? {}).some((partId) => context.needed.has(partId))),
    );
  const byName = (a: ListedPlate, b: ListedPlate) =>
    a.plate.name.localeCompare(b.plate.name, undefined, { sensitivity: 'base', numeric: true });
  const { key, direction } = query.sort;
  const printed = (entry: ListedPlate) =>
    entry.plate.lastPrintedAt == null ? null : Date.parse(entry.plate.lastPrintedAt);
  return listed.sort((a, b) => {
    if (key === 'name') return direction === 'asc' ? byName(a, b) : byName(b, a);
    const order =
      key === 'printed'
        ? compareKnown(printed(a), printed(b), direction)
        : compareKnown(a.printS, b.printS, direction);
    return order || byName(a, b);
  });
}

/** A printer profile as a folder of plates. */
export interface PlateFolder {
  id: string;
  name: string;
  count: number;
  /** Up to four pictures of the plates inside, in the list's order. */
  pictures: string[];
}

/** One folder per printer profile that holds a listed plate, by name; empty profiles are left out. */
export function plateFolders(
  listed: readonly ListedPlate[],
  profiles: ReadonlyArray<{ id: string; name: string }>,
): PlateFolder[] {
  const byProfile = Map.groupBy(listed, (entry) => entry.plate.printerProfileId);
  return profiles
    .filter((profile) => byProfile.has(profile.id))
    .map((profile) => {
      const inside = byProfile.get(profile.id) ?? [];
      return {
        id: profile.id,
        name: profile.name,
        count: inside.length,
        pictures: inside
          .map((entry) => entry.thumbnailUrl)
          .filter((url) => url !== null)
          .slice(0, 4),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
