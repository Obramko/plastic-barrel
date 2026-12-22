import { effectNames, type FilamentMark } from './effects.ts';
import type { SpoolmanFilament } from './spoolman.ts';

/** Whether a filament suits a filament profile by the profile's links (M2a spec 2.4). */
export type Compatibility = 'linked' | 'not_linked' | 'unknown';

/**
 * Whether `filamentId` is among a profile's linked filaments; `unknown` when the profile has no
 * links at all, so nothing can be said.
 */
export function compatibility(
  links: readonly string[] | undefined,
  filamentId: string,
): Compatibility {
  if (links === undefined || links.length === 0) return 'unknown';
  return links.includes(filamentId) ? 'linked' : 'not_linked';
}

/**
 * What a named colour must agree on among its filaments (plan R21): `single` for a filament of one
 * colour, else its kind and its colours in order, such as `coaxial:#000000,#ff8800`. A named colour
 * holds filaments of one combination only.
 */
export function combinationOf(filament: SpoolmanFilament): string {
  if (filament.multiColourHexes === null || filament.multiColourHexes.length === 0) return 'single';
  return `${filament.multiColourKind ?? 'coaxial'}:${filament.multiColourHexes.join(',')}`;
}

/** A material as rules compare it: trimmed and in lower case (plan R31). */
export function materialKey(material: string): string {
  return material.trim().toLowerCase();
}

/** A Spoolman filament with the named colour it belongs to, if any, and its effect. */
export type NamedFilament = SpoolmanFilament &
  FilamentMark & { namedColour: { id: string; name: string } | null };

/** How a list of Spoolman filaments is narrowed (M2a spec section 6). */
export interface FilamentQuery {
  /** Part of the name, maker, material, named colour or effect, without regard to case. */
  search?: string;
  /** Compared trimmed and without regard to case. */
  material?: string;
  /** The maker's name, without regard to case. */
  maker?: string;
  /** A named colour's id, or `none` for filaments without a named colour. */
  colour?: string;
  /** Filament ids to leave out, such as those already linked to a profile. */
  exclude?: ReadonlySet<string>;
}

/**
 * The filaments that match the query, each with its named colour and effect, in Spoolman's id order.
 * `namedOf` gives the named colour of a filament id, `markOf` its effect.
 */
export function filterFilaments(
  filaments: readonly SpoolmanFilament[],
  namedOf: (filamentId: string) => { id: string; name: string } | null,
  markOf: (filamentId: string) => FilamentMark,
  query: FilamentQuery,
): NamedFilament[] {
  const search = query.search?.trim().toLowerCase() ?? '';
  const material = query.material === undefined ? null : materialKey(query.material);
  const maker = query.maker?.trim().toLowerCase() ?? '';
  return filaments
    .map((filament) => ({
      ...filament,
      namedColour: namedOf(filament.id),
      ...markOf(filament.id),
    }))
    .filter((filament) => {
      if (query.exclude?.has(filament.id) === true) return false;
      if (material !== null && material !== '' && materialKey(filament.material) !== material) {
        return false;
      }
      if (maker !== '' && (filament.vendor ?? '').toLowerCase() !== maker) return false;
      if (query.colour === 'none' && filament.namedColour !== null) return false;
      if (
        query.colour !== undefined &&
        query.colour !== 'none' &&
        query.colour !== '' &&
        filament.namedColour?.id !== query.colour
      ) {
        return false;
      }
      if (search === '') return true;
      return [
        filament.name,
        filament.vendor ?? '',
        filament.material,
        filament.namedColour?.name ?? '',
        ...effectNames(filament.effect),
      ].some((text) => text.toLowerCase().includes(search));
    })
    .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
}
