import { Trans } from '@lingui/react/macro';
import type { BedPoint } from '@plastic-barrel/core';

/** The bed's limits in G-code millimetres, as the printer's axes give them. */
export interface BedLimits {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** How an object on the bed is drawn. */
export type BedObjectLook = 'plain' | 'current' | 'excluded';

/** An object of a print or a file on the picture of the bed. */
export interface BedObjectMark {
  id: string;
  /** The number on the bed, which the list beside the picture repeats. */
  number: number;
  /** Its outline in mm; null draws a small square at its centre. */
  polygon: readonly BedPoint[] | null;
  /** Its centre in mm; null takes the middle of the outline. */
  center: BedPoint | null;
  look: BedObjectLook;
}

export interface BedPictureProps {
  /** The bed's limits; null draws the area around the objects. */
  bed: BedLimits | null;
  objects: readonly BedObjectMark[];
  /** The objects drawn as chosen. */
  selected?: ReadonlySet<string>;
  /**
   * Picks an object by a click or a tap on it. The picture is a shortcut for a pointer: the list
   * beside it must offer the same choice to a keyboard and a screen reader.
   */
  onPick?: (id: string) => void;
}

/** The side of the square drawn for an object with no outline, as a share of the bed. */
const MARK_SHARE = 0.04;

function middleOf(object: BedObjectMark): BedPoint | null {
  if (object.center !== null) return object.center;
  if (object.polygon === null || object.polygon.length === 0) return null;
  const xs = object.polygon.map(([x]) => x);
  const ys = object.polygon.map(([, y]) => y);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** The area the objects lie in, with a margin, when the printer does not say where its bed is. */
function boundsOf(objects: readonly BedObjectMark[]): BedLimits {
  const points = objects.flatMap((object) => {
    const middle = middleOf(object);
    return [...(object.polygon ?? []), ...(middle === null ? [] : [middle])];
  });
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const margin = Math.max(maxX - minX, maxY - minY, 10) * 0.15;
  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin };
}

const SHAPE: Record<BedObjectLook | 'selected', string> = {
  plain: 'fill-surface stroke-control-edge',
  current: 'fill-busy/25 stroke-busy',
  excluded: 'fill-none stroke-faint',
  selected: 'fill-brass-tint stroke-brass-hi',
};

const BADGE: Record<BedObjectLook | 'selected', string> = {
  plain: 'border-control-edge text-text',
  current: 'border-busy text-text',
  excluded: 'border-rule text-faint line-through',
  selected: 'border-brass-hi text-text',
};

/**
 * A picture of the bed as a person in front of the printer sees it, the back at the top, with the
 * objects of a print where they lie, each numbered. The object printing now is drawn in the colour
 * of printing, an excluded one dashed and faint, a chosen one in brass.
 */
export function BedPicture({ bed, objects, selected, onPick }: BedPictureProps) {
  const limits = bed ?? boundsOf(objects);
  const width = Math.max(limits.maxX - limits.minX, 1);
  const height = Math.max(limits.maxY - limits.minY, 1);
  const side = Math.max(width, height) * MARK_SHARE;
  const toX = (x: number) => x - limits.minX;
  const toY = (y: number) => limits.maxY - y;
  const lookOf = (object: BedObjectMark) =>
    selected?.has(object.id) === true ? 'selected' : object.look;
  // The chosen and the current objects on top, so their edges are never hidden by a neighbour.
  const order = [...objects].sort(
    (a, b) => Number(lookOf(a) !== 'plain') - Number(lookOf(b) !== 'plain'),
  );

  return (
    <div className="flex w-full flex-col gap-1.5">
      <span className="text-center text-meta text-muted">
        <Trans context="the far side of a printer's bed">Back</Trans>
      </span>
      <div
        aria-hidden="true"
        className="relative w-full overflow-hidden rounded-surface border border-control-edge bg-field"
        style={{ aspectRatio: `${width} / ${height}` }}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
        >
          {order.map((object) => {
            const look = lookOf(object);
            const pickable = onPick !== undefined && object.look !== 'excluded';
            const shared = {
              className: `${SHAPE[look]} ${pickable ? 'cursor-pointer' : ''}`,
              strokeWidth: look === 'selected' || look === 'current' ? 2 : 1,
              vectorEffect: 'non-scaling-stroke' as const,
              ...(look === 'excluded' ? { strokeDasharray: '4 3' } : {}),
              ...(pickable ? { onClick: () => onPick(object.id) } : {}),
            };
            if (object.polygon !== null && object.polygon.length >= 3) {
              const points = object.polygon.map(([x, y]) => `${toX(x)},${toY(y)}`).join(' ');
              return <polygon key={object.id} points={points} {...shared} />;
            }
            const middle = middleOf(object);
            if (middle === null) return null;
            return (
              <rect
                key={object.id}
                x={toX(middle[0]) - side / 2}
                y={toY(middle[1]) - side / 2}
                width={side}
                height={side}
                {...shared}
              />
            );
          })}
        </svg>
        {objects.map((object) => {
          const middle = middleOf(object);
          if (middle === null) return null;
          const look = lookOf(object);
          return (
            <span
              key={object.id}
              className={`mono pointer-events-none absolute flex size-6 -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-full border bg-ground text-meta ${BADGE[look]}`}
              style={{
                left: `${(toX(middle[0]) / width) * 100}%`,
                bottom: `${((middle[1] - limits.minY) / height) * 100}%`,
              }}
            >
              {object.number}
            </span>
          );
        })}
      </div>
      <span className="text-center text-meta text-muted">
        <Trans>Front, where you stand</Trans>
      </span>
    </div>
  );
}
