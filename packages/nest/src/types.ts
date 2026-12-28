/**
 * Placement contract, the same as in the Python library: a placed copy is the part's own outline turned by `angle`
 * degrees counter-clockwise around (0, 0) and then moved by `x`, `y`. The bed's front-left corner is (0, 0), X goes to
 * the right, Y to the back, millimetres.
 */
export type Point = readonly [x: number, y: number];

/** A mesh as flat arrays: x, y, z of every vertex and three vertex numbers of every triangle. */
export interface Mesh {
  vertices: ArrayLike<number>;
  triangles: ArrayLike<number>;
}

export interface Piece {
  /** Counter-clockwise. */
  outer: Point[];
  /** Clockwise. */
  holes: Point[][];
}

/** A part seen from above. More than one piece when the part stands on separate feet, none when it has no area. */
export type Outline = Piece[];

/** `count` copies of a part in one set. */
export interface Item {
  outline: Outline;
  count: number;
}

export interface Bed {
  width: number;
  depth: number;
  /** The tallest part that prints on it. */
  height?: number;
  /** Parts lie inside these areas together. None means the whole rectangle; a round bed is one with many corners. */
  allowed?: Point[][];
  /** Areas that stay free. */
  excluded?: Point[][];
}

export interface Placement {
  /** Index into the items. */
  item: number;
  x: number;
  y: number;
  angle: number;
}
