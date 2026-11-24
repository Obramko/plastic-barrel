import { useLingui } from '@lingui/react/macro';
import { QUEUE_PALETTE } from '@plastic-barrel/core';

export type PaletteColour = (typeof QUEUE_PALETTE)[number];

/**
 * The palette's tokens, written out: Tailwind keeps a theme variable in the build only when a source
 * names it.
 */
const TOKENS: Record<string, string> = {
  'series-1': 'var(--color-series-1)',
  'series-2': 'var(--color-series-2)',
  'series-3': 'var(--color-series-3)',
  'series-4': 'var(--color-series-4)',
  'series-5': 'var(--color-series-5)',
  'series-6': 'var(--color-series-6)',
  'series-7': 'var(--color-series-7)',
  'series-8': 'var(--color-series-8)',
} satisfies Record<PaletteColour, string>;

/** What a queue's colour paints with: the palette token, or the `#rrggbb` a person chose. */
export function queueColourCss(colour: string | undefined): string {
  if (colour === undefined) return 'var(--color-faint)';
  return TOKENS[colour] ?? colour;
}

/** The palette with the names a person knows its colours by, in the palette's order. */
export function useQueueSwatches(): Array<{ id: PaletteColour; name: string }> {
  const { t } = useLingui();
  const names: Record<PaletteColour, string> = {
    'series-1': t`orange`,
    'series-2': t`blue`,
    'series-3': t`green`,
    'series-4': t`violet`,
    'series-5': t`teal`,
    'series-6': t`pink`,
    'series-7': t`yellow`,
    'series-8': t`slate`,
  };
  return QUEUE_PALETTE.map((id) => ({ id, name: names[id] }));
}
