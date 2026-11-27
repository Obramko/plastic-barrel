/** A point in G-code coordinates, in millimetres: `[x, y]`. */
export type BedPoint = [number, number];

export type BedShape = 'rectangle' | 'circle' | 'polygon';

/** What a printer can print on: the bed outline, an area of it that must stay empty, and the height. */
export interface BedGeometry {
  /** The printable outline, in G-code coordinates (spec 3.2a). */
  polygon: BedPoint[];
  /** An outline inside the bed that must stay empty, such as a purge corner; empty for none. */
  exclude: BedPoint[];
  /** The tallest print, in millimetres; for reference, as no start check reads it. */
  maxHeight: number;
}

export interface BedDescription {
  shape: BedShape;
  /** The bounding box of the outline, in millimetres. */
  width: number;
  depth: number;
  /** The bounding box's lowest corner; negative for a delta bed centred on 0,0. */
  originX: number;
  originY: number;
}

/** How far from round a circle's points may be, as a share of its radius. */
const ROUND_TOLERANCE = 0.01;
/** The fewest points that count as a circle rather than a polygon. */
const CIRCLE_POINTS = 8;

function isRectangle(points: BedPoint[]): boolean {
  if (points.length !== 4) return false;
  const xs = new Set(points.map(([x]) => x));
  const ys = new Set(points.map(([, y]) => y));
  if (xs.size !== 2 || ys.size !== 2) return false;
  return points.every(([x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length] as BedPoint;
    return x === nextX || y === nextY;
  });
}

function isCircle(points: BedPoint[]): boolean {
  if (points.length < CIRCLE_POINTS) return false;
  const centreX = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const centreY = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const radii = points.map(([x, y]) => Math.hypot(x - centreX, y - centreY));
  const radius = radii.reduce((sum, r) => sum + r, 0) / radii.length;
  return radius > 0 && radii.every((r) => Math.abs(r - radius) <= radius * ROUND_TOLERANCE);
}

/** The shape and size of a bed outline. Throws a `RangeError` for fewer than three points. */
export function describeBed(polygon: BedPoint[]): BedDescription {
  if (polygon.length < 3) {
    throw new RangeError(`A bed outline needs at least 3 points, got ${polygon.length}`);
  }
  const xs = polygon.map(([x]) => x);
  const ys = polygon.map(([, y]) => y);
  const originX = Math.min(...xs);
  const originY = Math.min(...ys);
  return {
    shape: isRectangle(polygon) ? 'rectangle' : isCircle(polygon) ? 'circle' : 'polygon',
    width: Math.max(...xs) - originX,
    depth: Math.max(...ys) - originY,
    originX,
    originY,
  };
}

/** A rectangular bed from 0,0, for a model entered by hand. */
export function rectangleBed(width: number, depth: number): BedPoint[] {
  return [
    [0, 0],
    [width, 0],
    [width, depth],
    [0, depth],
  ];
}

const CIRCLE_SEGMENTS = 72;

/** A round bed centred on 0,0, as delta printers have, for a model entered by hand. */
export function circleBed(diameter: number): BedPoint[] {
  const radius = diameter / 2;
  return Array.from({ length: CIRCLE_SEGMENTS }, (_, index): BedPoint => {
    const angle = (2 * Math.PI * index) / CIRCLE_SEGMENTS;
    return [round(radius * Math.cos(angle)), round(radius * Math.sin(angle))];
  });
}

/** Two decimals are a hundredth of a millimetre, finer than any printer. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}
