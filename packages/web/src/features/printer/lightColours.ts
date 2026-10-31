import { useLingui } from '@lingui/react/macro';

/** The colours offered with a colour-capable light; white is no colour at all (`colour: null`). */
export const COLOURS = [
  { id: 'white', hex: null, css: '#f5f1ea' },
  { id: 'warm', hex: '#ffc98a', css: '#ffc98a' },
  { id: 'red', hex: '#ff4d4d', css: '#ff4d4d' },
  { id: 'green', hex: '#3ecf72', css: '#3ecf72' },
  { id: 'blue', hex: '#4d8dff', css: '#4d8dff' },
] as const;

export type ColourId = (typeof COLOURS)[number]['id'];

/** The colour a stored `#rrggbb` is, or null when the list does not have it. */
export function colourOfHex(hex: string | null): ColourId | null {
  if (hex === null) return 'white';
  const lower = hex.toLowerCase();
  if (lower === '#ffffff') return 'white';
  return COLOURS.find((entry) => entry.hex === lower)?.id ?? null;
}

/** The names of the colours, in the app language. */
export function useColourNames(): Record<ColourId, string> {
  const { t } = useLingui();
  return {
    white: t`White`,
    warm: t`Warm white`,
    red: t`Red`,
    green: t`Green`,
    blue: t`Blue`,
  };
}
