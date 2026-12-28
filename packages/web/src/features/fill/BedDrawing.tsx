import type { Bed, Outline, Placement, Point } from '@plastic-barrel/nest';

/** Parts of a set in the order of the set: neighbouring kinds must differ, not mean anything. */
const TONES = ['fill-muted', 'fill-control-edge', 'fill-brass-lo', 'fill-furniture'];

const pathOf = (rings: ReadonlyArray<readonly Point[]>) =>
  rings
    .map((ring) => `M${ring.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`)
    .join('');

/** A bed seen from above with its parts, its front at the bottom. The caption says what it is. */
export function BedDrawing({
  bed,
  outlines,
  placements,
}: {
  bed: Bed;
  /** By the item a placement names. */
  outlines: readonly Outline[];
  placements: readonly Placement[];
}) {
  const { width, depth, allowed = [], excluded = [] } = bed;
  const shapes = outlines.map((outline) =>
    pathOf(outline.flatMap(({ outer, holes }) => [outer, ...holes])),
  );
  const plain = allowed.length === 0;
  return (
    <svg
      viewBox={`0 0 ${width} ${depth}`}
      aria-hidden="true"
      className={`block w-full overflow-hidden rounded-sm ${plain ? 'bg-field ring-1 ring-furniture' : ''}`}
    >
      <g transform={`translate(0 ${depth}) scale(1 -1)`}>
        {!plain && (
          <path
            d={pathOf(allowed)}
            vectorEffect="non-scaling-stroke"
            className="fill-field stroke-furniture"
          />
        )}
        {excluded.length > 0 && <path d={pathOf(excluded)} className="fill-rule" />}
        {placements.map(({ item, x, y, angle }, index) => (
          <path
            // biome-ignore lint/suspicious/noArrayIndexKey: copies of a part differ in nothing else
            key={index}
            d={shapes[item]}
            fillRule="evenodd"
            transform={`translate(${x} ${y}) rotate(${angle})`}
            className={TONES[item % TONES.length]}
          />
        ))}
      </g>
    </svg>
  );
}
