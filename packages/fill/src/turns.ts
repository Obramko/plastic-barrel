import type { Outline, Point } from 'platenest';

/** From this share of the box a part has as it lies, a smaller one is not worth a turn. */
const ALIKE = 0.99;

/** The corners of the convex hull, counter-clockwise. */
function hullOf(outline: Outline): Point[] {
  const points = outline
    .flatMap(({ outer }) => outer)
    .toSorted(([ax, ay], [bx, by]) => ax - bx || ay - by);
  const half = (sorted: Point[]) => {
    const chain: Point[] = [];
    for (const point of sorted) {
      while (chain.length > 1) {
        const [ax, ay] = chain.at(-2) as Point;
        const [bx, by] = chain.at(-1) as Point;
        if ((bx - ax) * (point[1] - ay) - (by - ay) * (point[0] - ax) > 0) break;
        chain.pop();
      }
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(points), ...half(points.toReversed())];
}

/**
 * How far to turn a part, in degrees from -45 to 45, so that the rectangle around it is the
 * smallest; 0 when it is about as small already. Such a rectangle has a side along the convex hull.
 */
export function compactTurn(outline: Outline): number {
  const hull = hullOf(outline);
  const boxAlong = (dx: number, dy: number) => {
    let [left, right, front, back] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of hull) {
      const along = x * dx + y * dy;
      const across = y * dx - x * dy;
      left = Math.min(left, along);
      right = Math.max(right, along);
      front = Math.min(front, across);
      back = Math.max(back, across);
    }
    return (right - left) * (back - front);
  };
  let least = ALIKE * boxAlong(1, 0);
  let turn = 0;
  hull.forEach(([x, y], index) => {
    const [nextX, nextY] = hull[(index + 1) % hull.length] as Point;
    const length = Math.hypot(nextX - x, nextY - y);
    const area = boxAlong((nextX - x) / length, (nextY - y) / length);
    if (area >= least) return;
    least = area;
    const angle = (Math.atan2(nextY - y, nextX - x) * 180) / Math.PI;
    turn = Math.round(angle / 90) * 90 - angle;
  });
  return turn;
}
