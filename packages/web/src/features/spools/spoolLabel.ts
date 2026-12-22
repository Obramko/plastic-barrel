import {
  colourWithEffect,
  DEFAULT_SETTINGS,
  type SpoolLabelParts,
  type SpoolLabelSettings,
  spoolLabelParts,
} from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useSettings } from '../../app/settings.ts';
import { hexOf } from '../production/bits.tsx';
import { useEffectName } from '../production/effects.ts';
import {
  filamentEffectsQuery,
  type NamedColour,
  namedColoursQuery,
} from '../production/queries.ts';

/**
 * What a spool label is drawn from (spool label design): a printer's loaded spool, a start
 * preview's or a spool of the farm's Spoolman.
 */
export interface LabelSpool {
  source: 'spoolman' | 'manual' | (string & {});
  id: string | null;
  filamentId: string | null;
  material: string;
  /** A Spoolman colour code, or the words typed for a hand-entered filament. */
  colour: string;
  filamentName: string | null;
  vendor: string | null;
  multiColourHexes: string[] | null;
  multiColourKind: 'coaxial' | 'longitudinal' | null;
  comment: string | null;
}

/** A spool as the spool list gives it, made into what a label is drawn from. */
export function labelSpoolOfRow(row: {
  id: string;
  comment?: string | null;
  filament: {
    id: string;
    name: string;
    vendor: string | null;
    material: string;
    colourHex: string | null;
    multiColourHexes: string[] | null;
    multiColourKind: 'coaxial' | 'longitudinal' | null;
  };
}): LabelSpool {
  const { filament } = row;
  return {
    source: 'spoolman',
    id: row.id,
    filamentId: filament.id,
    material: filament.material,
    colour: filament.colourHex ?? '',
    filamentName: filament.name,
    vendor: filament.vendor,
    multiColourHexes: filament.multiColourHexes,
    multiColourKind: filament.multiColourKind,
    comment: row.comment ?? null,
  };
}

export interface SpoolLook {
  parts: SpoolLabelParts;
  /** The colours to draw, `#rrggbb`; none draws an empty ring. */
  hexes: string[];
  kind: 'coaxial' | 'longitudinal' | null;
}

const KEYS = ['spoolTitle', 'spoolShowVendor', 'spoolShowNumber', 'spoolShowComment'] as const;

/** The farm's spool label settings, the defaults until the settings arrive. */
export function useSpoolLabelSettings(): SpoolLabelSettings {
  const effective = useSettings().data?.effective;
  const out = {} as Record<(typeof KEYS)[number], string>;
  for (const key of KEYS) out[key] = effective?.[key] ?? DEFAULT_SETTINGS[key];
  return out as SpoolLabelSettings;
}

/** The farm's name for a filament's colour, with its effect after it; null when it has none. */
function colourNameOf(
  spool: LabelSpool,
  named: readonly NamedColour[],
  effectOf: (filamentId: string) => string | null,
): string | null {
  if (spool.source === 'manual') return spool.colour.trim() === '' ? null : spool.colour.trim();
  const { filamentId } = spool;
  if (filamentId === null) return null;
  const colour = named.find((candidate) => candidate.filamentIds?.includes(filamentId));
  return colour === undefined ? null : colourWithEffect(colour.name, effectOf(filamentId));
}

/** A hand-entered filament's colours: hex codes as they are, words by the farm's named colours. */
function manualHexes(colour: string, named: readonly NamedColour[]): string[] {
  return colour
    .split(',')
    .map((word) => word.trim())
    .filter((word) => word !== '')
    .flatMap((word) => {
      const hex = /^#?[0-9a-f]{6}$/i.test(word)
        ? hexOf(word)
        : (named.find((entry) => entry.name.toLowerCase() === word.toLowerCase())?.hex ?? null);
      return hex === null ? [] : [hex];
    });
}

/**
 * How to draw a spool: its label's parts under the farm's settings and its colours. The farm's
 * named colours and effects give the colour name and a hand-entered filament's swatch. `chosen` draws it under
 * settings not saved yet, such as the choices of the setting's own example.
 */
export function useSpoolLabel(chosen?: SpoolLabelSettings): (spool: LabelSpool) => SpoolLook {
  const api = useApi();
  const farm = useSpoolLabelSettings();
  const settings = chosen ?? farm;
  const answer = useQuery(namedColoursQuery(api)).data;
  const named = Array.isArray(answer) ? answer : [];
  const marks = useQuery(filamentEffectsQuery(api)).data;
  const effects = Array.isArray(marks) ? marks : [];
  const effectName = useEffectName();
  const effectOf = (filamentId: string) => {
    const effect = effects.find((candidate) => candidate.filamentIds.includes(filamentId));
    return effect === undefined ? null : effectName(effect);
  };
  return (spool) => {
    const parts = spoolLabelParts(
      {
        ...spool,
        source: spool.source === 'manual' ? 'manual' : 'spoolman',
        colourName: colourNameOf(spool, named, effectOf),
      },
      settings,
    );
    // A server older than the label leaves the label facts out.
    const multi = spool.multiColourHexes ?? null;
    if (spool.source === 'manual') {
      return { parts, hexes: manualHexes(spool.colour, named), kind: null };
    }
    if (multi !== null && multi.length > 1) {
      return { parts, hexes: multi, kind: spool.multiColourKind ?? 'coaxial' };
    }
    const hex = hexOf(multi?.[0] ?? spool.colour);
    return { parts, hexes: hex === null ? [] : [hex], kind: null };
  };
}
