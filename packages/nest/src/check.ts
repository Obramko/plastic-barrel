import { areaPathsD, differenceD, FillRule, intersectD } from 'clipper2-ts';
import { regionOf } from './bed.ts';
import { type Bounds, boundsOf, place } from './outline.ts';
import type { Bed, Item, Outline, Placement, Point } from './types.ts';

/** Millimetres of a distance, and square millimetres of an overlap, that are rounding. */
const ROUNDING = 0.01;

/** What is wrong with a layout, measured on the exact outlines; empty when it holds. */
export function faults(items: readonly Item[], bed: Bed, spacing: number, placements: readonly Placement[]): string[] {
  const found: string[] = [];
  const copies: { index: number; outline: Outline; bounds: Bounds }[] = [];
  const margin = spacing / 2 - ROUNDING;
  const region = regionOf(bed, 0);
  const free = region && { outline: region.map((outer) => ({ outer, holes: [] })), bounds: [0, 0, bed.width, bed.depth] as Bounds };
  placements.forEach((placement, index) => {
    if (![placement.x, placement.y, placement.angle].every(Number.isFinite)) {
      found.push(`copy ${index}: x, y or angle is not a number`);
      return;
    }
    const outline = place(items[placement.item]!.outline, placement);
    const bounds = boundsOf(outline);
    const [x0, y0, x1, y1] = bounds;
    if (Math.min(x0, y0, bed.width - x1, bed.depth - y1) < margin) {
      found.push(`copy ${index} is too close to the edge of the bed or outside it`);
    }
    if (free && (leaves(outline, free.outline) || distance(outline, free, spacing / 2) < margin)) {
      found.push(`copy ${index} is too close to the edge of the allowed area or outside it`);
    }
    for (const other of copies) {
      if (apart(bounds, other.bounds) >= spacing + ROUNDING) continue;
      const gap = inside(outline, other.outline) || inside(other.outline, outline) ? 0 : distance(outline, other, spacing);
      const area = gap < ROUNDING ? overlap(outline, other.outline) : 0;
      if (area > ROUNDING) found.push(`copies ${other.index} and ${index} overlap by ${area.toFixed(3)} mm2`);
      else if (gap < spacing - ROUNDING) {
        found.push(`copies ${other.index} and ${index}: gap ${gap.toFixed(3)}, at least ${spacing} expected`);
      }
    }
    copies.push({ index, outline, bounds });
  });
  return found;
}

/** How far apart two boxes are along the direction that separates them more. */
function apart(a: Bounds, b: Bounds): number {
  return Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);
}

const paths = (outline: Outline) => outline.flatMap(({ outer, holes }) => [outer, ...holes]);

/** Whether a corner of `a` lies inside `b`. Enough for a part swallowed whole; crossing edges are found by distance. */
function inside(a: Outline, b: Outline): boolean {
  return a.some(({ outer }) => {
    const [x, y] = outer[0]!;
    let within = false;
    for (const path of paths(b)) {
      path.forEach(([x1, y1], i) => {
        const [x2, y2] = path[(i + 1) % path.length]!;
        if (y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1)) within = !within;
      });
    }
    return within;
  });
}

const toPaths = (rings: readonly (readonly Point[])[]) => rings.map((path) => path.map(([x, y]) => ({ x, y })));

/** Whether more of the outline than rounding lies outside the free area. */
function leaves(outline: Outline, free: Outline): boolean {
  const out = differenceD(toPaths(paths(outline)), toPaths(paths(free)), FillRule.NonZero, 4);
  return Math.abs(areaPathsD(out)) > ROUNDING;
}

function overlap(a: Outline, b: Outline): number {
  return Math.abs(areaPathsD(intersectD(toPaths(paths(a)), toPaths(paths(b)), FillRule.NonZero, 4)));
}

type Edge = [from: Point, to: Point, bounds: Bounds];

/** The edges of an outline that come within `reach` of a box. */
function edgesNear(outline: Outline, box: Bounds, reach: number): Edge[] {
  const edges: Edge[] = [];
  for (const path of paths(outline)) {
    path.forEach((from, i) => {
      const to = path[(i + 1) % path.length]!;
      const bounds: Bounds = [
        Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1]),
      ];
      if (apart(bounds, box) < reach) edges.push([from, to, bounds]);
    });
  }
  return edges;
}

/** The distance between two outlines, or `reach` when it is not smaller. */
function distance(a: Outline, other: { outline: Outline; bounds: Bounds }, reach: number): number {
  let best = Math.max(reach, ROUNDING);
  const near = edgesNear(a, other.bounds, best);
  for (const [p, q, box] of edgesNear(other.outline, boundsOf(a), best)) {
    for (const [r, s, bounds] of near) {
      if (apart(box, bounds) < best) best = Math.min(best, betweenEdges(p, q, r, s));
    }
  }
  return best;
}

function betweenEdges(p: Point, q: Point, r: Point, s: Point): number {
  const side = (a: Point, b: Point, c: Point) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  if (side(p, q, r) !== side(p, q, s) && side(r, s, p) !== side(r, s, q)) return 0;
  return Math.min(toEdge(p, r, s), toEdge(q, r, s), toEdge(r, p, q), toEdge(s, p, q));
}

function toEdge([x, y]: Point, [x1, y1]: Point, [x2, y2]: Point): number {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const along = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - x1 - along * dx, y - y1 - along * dy);
}
