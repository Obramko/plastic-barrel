import { effectNames, type FilamentMark } from './effects.ts';
import { materialKey } from './filament-maps.ts';
import type { NamedSpoolCorrection, SpoolmanFilament } from './spoolman.ts';

/**
 * How a spool's filament stands to the filament profile the picker is for (M2a spec 2.9): linked to
 * it, not linked, of another material, or `unknown` when the profile has no links at all.
 */
export type SpoolLink = 'linked' | 'not_linked' | 'other_material' | 'unknown';

/** One spool as the spool picker lists it. */
export interface SpoolRow {
  id: string;
  filament: SpoolmanFilament & FilamentMark & { namedColour: string | null };
  remainingG: number | null;
  /** What Spoolman shows, and why the farm's number differs (corrected grams design). */
  spoolmanG: number | null;
  correction: NamedSpoolCorrection | null;
  /** The spool's comment in Spoolman; null for none. */
  comment: string | null;
  /** `new` when nothing was used from it. */
  state: 'new' | 'started';
  link: SpoolLink;
  /** The printer the spool is active on, and whether that printer prints from it; null for none. */
  printer: { id: string; name: string; printing: boolean } | null;
}

export interface SpoolQuery {
  profileId: string | null;
  /** The spool number, the filament name, the named colour or the effect, without regard to case. */
  search: string;
  /** Compared trimmed and without regard to case; null for every material. */
  material: string | null;
  /** The maker's name, without regard to case; null for every maker. */
  maker: string | null;
  /** A named colour's name, without regard to case; null for every colour. */
  colour: string | null;
  state: 'all' | 'new' | 'started';
  /** A filament id whose unused spools come first, for "Spool replaced"; null for none. */
  firstOf: string | null;
  /** The most spools each group returns. */
  limit: number;
  /**
   * Only spools of filaments linked to the profile, for a print that is paused; a spool whose link
   * is `unknown` stays, since a profile without links says nothing.
   */
  compatibleOnly?: boolean;
  /** Only spools of the filaments this takes, such as the colour rules of a print's orders. */
  filamentFits?: ((filamentId: string) => boolean) | null;
}

export interface SpoolGroup {
  /** How many spools the group holds, beyond `limit` too. */
  count: number;
  spools: SpoolRow[];
}

export interface SpoolList {
  /** Every spool, before the query. */
  total: number;
  /** The spools the query keeps. */
  found: number;
  /** Spools of filaments linked to the profile; every spool when the profile has no links. */
  linked: SpoolGroup;
  /** The other spools, not linked or of another material. */
  other: SpoolGroup;
  /** Quick colour chips: the named colours of the spools the query keeps without its colour. */
  colours: Array<{ name: string; hex: string | null; count: number }>;
}

/** Whether the spool passes the query; `withColour` false skips the colour filter, for the chips. */
function keeps(row: SpoolRow, query: SpoolQuery, withColour: boolean): boolean {
  if (query.compatibleOnly === true && row.link !== 'linked' && row.link !== 'unknown') {
    return false;
  }
  if (query.filamentFits != null && !query.filamentFits(row.filament.id)) return false;
  if (
    query.material !== null &&
    materialKey(row.filament.material) !== materialKey(query.material)
  ) {
    return false;
  }
  if (
    query.maker !== null &&
    (row.filament.vendor ?? '').toLowerCase() !== query.maker.trim().toLowerCase()
  ) {
    return false;
  }
  if (query.state !== 'all' && row.state !== query.state) return false;
  if (
    withColour &&
    query.colour !== null &&
    (row.filament.namedColour ?? '').toLowerCase() !== query.colour.trim().toLowerCase()
  ) {
    return false;
  }
  const search = query.search.trim().toLowerCase();
  if (search === '') return true;
  return [
    row.id,
    row.filament.name,
    row.filament.namedColour ?? '',
    ...effectNames(row.filament.effect),
  ].some((text) => text.toLowerCase().includes(search));
}

/**
 * The order of the picker: with `firstOf`, unused spools of that filament first; then started
 * spools, the ones with less left first, a spool of unknown weight last; then by number.
 */
function order(query: SpoolQuery): (a: SpoolRow, b: SpoolRow) => number {
  const rank = (row: SpoolRow) =>
    query.firstOf !== null && row.filament.id === query.firstOf && row.state === 'new' ? 0 : 1;
  return (a, b) =>
    rank(a) - rank(b) ||
    (a.state === b.state ? 0 : a.state === 'started' ? -1 : 1) ||
    (a.remainingG ?? Number.POSITIVE_INFINITY) - (b.remainingG ?? Number.POSITIVE_INFINITY) ||
    Number(a.id) - Number(b.id) ||
    a.id.localeCompare(b.id);
}

/**
 * Searches, filters, sorts, counts and cuts the spools of the farm for the spool picker (M2a spec
 * 2.9, plan R34), so a farm with 200 spools sends one page.
 */
export function listSpools(rows: readonly SpoolRow[], query: SpoolQuery): SpoolList {
  const sorted = rows.filter((row) => keeps(row, query, true)).sort(order(query));
  const isFirst = (row: SpoolRow) => row.link === 'linked' || row.link === 'unknown';
  const linked = sorted.filter(isFirst);
  const other = sorted.filter((row) => !isFirst(row));
  const chips = new Map<string, { name: string; hex: string | null; count: number }>();
  for (const row of rows) {
    const name = row.filament.namedColour;
    if (name === null || !keeps(row, query, false)) continue;
    const chip = chips.get(name) ?? { name, hex: row.filament.colourHex, count: 0 };
    chip.count += 1;
    chips.set(name, chip);
  }
  return {
    total: rows.length,
    found: sorted.length,
    linked: { count: linked.length, spools: linked.slice(0, query.limit) },
    other: { count: other.length, spools: other.slice(0, query.limit) },
    colours: [...chips.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
