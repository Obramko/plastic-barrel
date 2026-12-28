import type { Mesh, Point } from '../src/types.ts';

/** Prisms over convex polygons, as one mesh. */
export function prisms(polygons: Point[][], height = 5): Mesh {
  const vertices: number[] = [];
  const triangles: number[] = [];
  for (const polygon of polygons) {
    const first = vertices.length / 3;
    const n = polygon.length;
    for (const z of [0, height]) for (const [x, y] of polygon) vertices.push(x, y, z);
    for (let i = 1; i < n - 1; i++) {
      triangles.push(first, first + i + 1, first + i);
      triangles.push(first + n, first + n + i, first + n + i + 1);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push(first + i, first + j, first + n + j, first + i, first + n + j, first + n + i);
    }
  }
  return { vertices, triangles };
}

export function rect(x: number, y: number, w: number, d: number): Point[] {
  return [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
}

export const box = (w: number, d: number): Mesh => prisms([rect(0, 0, w, d)]);

export const frame = (w: number, d: number, wall: number): Mesh =>
  prisms([
    rect(0, 0, w, wall),
    rect(0, d - wall, w, wall),
    rect(0, wall, wall, d - 2 * wall),
    rect(w - wall, wall, wall, d - 2 * wall),
  ]);

export const bracket = (w: number, d: number, wall: number): Mesh =>
  prisms([rect(0, 0, w, wall), rect(0, 0, wall, d)]);

/** The ends of the ring miss each other by about 1e-15, as in the Python shapes. */
export function ring(outer: number, inner: number, segments = 64): Mesh {
  const at = (r: number, k: number): Point => {
    const a = (2 * Math.PI * k) / segments;
    return [outer / 2 + r * Math.cos(a), outer / 2 + r * Math.sin(a)];
  };
  return prisms(
    Array.from({ length: segments }, (_, k) => [
      at(inner / 2, k), at(outer / 2, k), at(outer / 2, k + 1), at(inner / 2, k + 1),
    ]),
  );
}
