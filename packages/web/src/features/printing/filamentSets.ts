import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { hexOf } from '../production/bits.tsx';
import { namedColoursQuery, partsQuery, spoolmanFilamentsQuery } from '../production/queries.ts';

/** The filament of one colour of a part in a recount row's key (see `filamentKey` in core). */
export type KeyEntry =
  | { roleId: string; kind: 'filaments'; filamentIds: string[] }
  | { roleId: string; kind: 'named'; namedColourId: string }
  | { roleId: string; kind: 'unknown' };

/**
 * Reads the key the server gives a part's filament set: colours joined by `;`, each as `roleId=` and
 * its filament ids joined by `+`, `named:` and a colour's id, or `unknown`; `none` for no colours.
 */
export function parseFilamentKey(key: string): KeyEntry[] {
  if (key === 'none' || key === '') return [];
  return key.split(';').map((entry) => {
    const cut = entry.indexOf('=');
    const roleId = entry.slice(0, cut);
    const value = entry.slice(cut + 1);
    if (value === 'unknown') return { roleId, kind: 'unknown' };
    if (value.startsWith('named:')) {
      return { roleId, kind: 'named', namedColourId: value.slice('named:'.length) };
    }
    return { roleId, kind: 'filaments', filamentIds: value.split('+').filter((id) => id !== '') };
  });
}

/** What a recount row says about its filaments: words ("Pink PLA") and the colours for a swatch. */
export interface FilamentLook {
  label: string;
  hexes: string[];
}

/**
 * Names the filament set of a part as the recount keys it: a Spoolman filament's name, a named
 * colour, "mixed" for several in one colour, with the colour's name in front when a part has more
 * than one.
 */
export function useFilamentLook(
  keys: readonly string[],
): (partId: string, key: string) => FilamentLook {
  const { t } = useLingui();
  const api = useApi();
  const entries = keys.flatMap(parseFilamentKey);
  const parts = useQuery({ ...partsQuery(api), enabled: entries.length > 0 }).data ?? [];
  const named = useQuery({
    ...namedColoursQuery(api),
    enabled: entries.some((entry) => entry.kind === 'named'),
  }).data;
  const filaments = useQuery({
    ...spoolmanFilamentsQuery(api),
    enabled: entries.some((entry) => entry.kind === 'filaments'),
  }).data?.filaments;
  return (partId, key) => {
    const part = parts.find((candidate) => candidate.id === partId);
    const looks = parseFilamentKey(key).map((entry) => {
      let label = t`colour unknown`;
      let hexes: string[] = [];
      if (entry.kind === 'named') {
        const found = named?.find((candidate) => candidate.id === entry.namedColourId);
        label = found?.name ?? label;
        const hex = hexOf(found?.hex ?? null);
        hexes = hex === null ? [] : [hex];
      } else if (entry.kind === 'filaments') {
        const found = entry.filamentIds.map((id) =>
          filaments?.find((filament) => filament.id === id),
        );
        label = entry.filamentIds.length > 1 ? t`mixed` : (found[0]?.name ?? label);
        hexes = found.flatMap((filament) => {
          const hex = hexOf(filament?.colourHex ?? null);
          return hex === null ? [] : [hex];
        });
      }
      const roleName = part?.roles.find((role) => role.id === entry.roleId)?.name;
      const many = (part?.roles.length ?? 0) > 1 && roleName !== undefined;
      return { label: many ? `${roleName}: ${label}` : label, hexes };
    });
    return {
      label: looks.map((look) => look.label).join(', '),
      hexes: looks.flatMap((look) => look.hexes),
    };
  };
}

/** The filament names of a run's slots, for a line under its plate: "Pink PLA, Yellow PLA". */
export function useSlotFilaments(
  runs: readonly { slots: readonly { filamentId: string | null }[] }[],
): (run: { slots: readonly { filamentId: string | null }[] }) => string {
  const api = useApi();
  const wanted = runs.some((run) => run.slots.some((slot) => slot.filamentId !== null));
  const filaments = useQuery({ ...spoolmanFilamentsQuery(api), enabled: wanted }).data?.filaments;
  return (run) =>
    [
      ...new Set(
        run.slots.flatMap((slot) => {
          const name = filaments?.find((filament) => filament.id === slot.filamentId)?.name;
          return name === undefined ? [] : [name];
        }),
      ),
    ].join(', ');
}
