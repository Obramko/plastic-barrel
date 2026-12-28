import { differenceD, EndType, FillRule, inflatePathsD, intersectD, JoinType, unionD } from 'clipper2-ts';
import type { Bed, Point } from './types.ts';

/** Decimals the areas are computed with. */
const PRECISION = 4;
/** A rounded corner is this close to the true one. */
const ARC = 0.002;

const toPaths = (polygons: readonly (readonly Point[])[]) => polygons.map((points) => points.map(([x, y]) => ({ x, y })));

/** Where parts may be, `margin` inside every edge; null for a bed that is a plain rectangle. */
export function regionOf(bed: Bed, margin: number): Point[][] | null {
  const { width, depth, allowed = [], excluded = [] } = bed;
  if (allowed.length + excluded.length === 0) return null;
  // one at a time: a polygon that runs clockwise counts like any other
  const whole = (polygons: Point[][]) =>
    toPaths(polygons).reduce((sum, path) => unionD(sum, [path], FillRule.NonZero, PRECISION), [] as ReturnType<typeof toPaths>);
  let region = toPaths([[[0, 0], [width, 0], [width, depth], [0, depth]]]);
  if (allowed.length > 0) region = intersectD(region, whole(allowed), FillRule.NonZero, PRECISION);
  if (excluded.length > 0) region = differenceD(region, whole(excluded), FillRule.NonZero, PRECISION);
  if (margin > 0) region = inflatePathsD(region, -margin, JoinType.Round, EndType.Polygon, 2, PRECISION, ARC);
  return region.map((path) => path.map(({ x, y }): Point => [x, y]));
}
