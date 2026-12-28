import {
  booleanOpDWithPolyTree,
  ClipType,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  type PolyPathD,
  PolyTreeD,
} from 'clipper2-ts';
import type { Outline, Point } from 'platenest';

/** Decimals of a millimetre outlines are computed on, as in platenest. */
const PRECISION = 4;
/** How far a drawn arc may be from a round one, in millimetres. */
const ARC = 0.01;

/** The outline with a brim of `by` millimetres around it. Pieces whose brims meet become one. */
export function grow(outline: Outline, by: number): Outline {
  if (by === 0) return outline;
  const paths = outline
    .flatMap(({ outer, holes }) => [outer, ...holes])
    .map((path) => path.map(([x, y]) => ({ x, y })));
  const grown = inflatePathsD(paths, by, JoinType.Round, EndType.Polygon, 2, PRECISION, ARC);
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Union, grown, null, tree, FillRule.NonZero, PRECISION);
  const result: Outline = [];
  const pathOf = (node: PolyPathD) => (node.poly ?? []).map(({ x, y }): Point => [x, y]);
  const collect = (parent: PolyPathD) => {
    for (let i = 0; i < parent.count; i++) {
      const outer = parent.child(i);
      const holes = Array.from({ length: outer.count }, (_, h) => outer.child(h));
      result.push({ outer: pathOf(outer), holes: holes.map(pathOf) });
      holes.forEach(collect);
    }
  };
  collect(tree);
  return result;
}
