/** How large a swatch is drawn: on a tile, in a label line, or on the printer page's card. */
export type SwatchSize = 'tile' | 'line' | 'card';

const SIZES: Record<SwatchSize, string> = {
  tile: 'size-4',
  line: 'size-7',
  card: 'size-11',
};

/**
 * A spool seen from the side, in its filament's colours. Several colours side by side (coextruded)
 * split it into sectors; colours one after another along the filament make rings from the first
 * colour in the centre. No colour draws an empty ring. Always beside the spool's name: it only
 * repeats it.
 */
export function SpoolSwatch({
  hexes,
  kind,
  size = 'line',
}: {
  hexes: readonly string[];
  kind: 'coaxial' | 'longitudinal' | null;
  size?: SwatchSize;
}) {
  const last = hexes.length - 1;
  const background =
    hexes.length === 0
      ? 'transparent'
      : hexes.length === 1
        ? (hexes[0] ?? 'transparent')
        : kind === 'longitudinal'
          ? `radial-gradient(circle closest-side, ${hexes
              .map((hex, i) => `${hex} ${Math.round((i / last) * 100)}%`)
              .join(', ')})`
          : `conic-gradient(${hexes
              .map(
                (hex, i) =>
                  `${hex} ${(i / hexes.length) * 100}% ${((i + 1) / hexes.length) * 100}%`,
              )
              .join(', ')})`;
  return (
    <span
      aria-hidden="true"
      data-testid="spool-swatch"
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full border border-control-edge ${SIZES[size]}`}
      style={{ background }}
    >
      {hexes.length > 0 && size !== 'tile' && (
        <span
          className={`rounded-full border border-control-edge bg-ground ${size === 'card' ? 'size-3' : 'size-2'}`}
        />
      )}
    </span>
  );
}
