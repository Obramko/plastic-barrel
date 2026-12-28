import { boundsOf, place } from './outline.ts';
import type { Bed, Item, Placement } from './types.ts';

const ROUNDING = 1e-3;

/** A copy as the rectangle around it, turned one way. */
interface Tile {
  item: number;
  angle: number;
  width: number;
  depth: number;
  /** From the rectangle's corner to the part's (0, 0). */
  x: number;
  y: number;
}

/**
 * Lays every copy in straight rows, by the rectangles around the parts. The layout is easy to clear from a bed and
 * finds an exact fit; `null` when the copies do not fit this way.
 */
export function rows(
  items: readonly Item[],
  bed: Bed,
  spacing: number,
  rotations: readonly number[],
): Placement[] | null {
  const turned = items.map(({ outline }, item) =>
    rotations.map((angle): Tile => {
      const [x0, y0, x1, y1] = boundsOf(place(outline, { item, x: 0, y: 0, angle }));
      return { item, angle, width: x1 - x0, depth: y1 - y0, x: -x0, y: -y0 };
    }),
  );
  const fitting = turned.map((tiles) =>
    tiles.filter(({ width, depth }) => fits(width + spacing, bed.width) && fits(depth + spacing, bed.depth)),
  );
  if (fitting.some((tiles) => tiles.length === 0)) return null;
  const pick = (better: (a: Tile, b: Tile) => boolean) =>
    fitting.map((tiles) => tiles.reduce((best, tile) => (better(tile, best) ? tile : best)));
  // everything lying, then everything standing: which one holds more depends on the bed
  for (const choice of [pick((a, b) => a.depth < b.depth), pick((a, b) => a.width < b.width)]) {
    const placements = shelves(choice, items, bed, spacing);
    if (placements) return placements;
  }
  return null;
}

const fits = (needed: number, room: number) => needed <= room + ROUNDING;

/** Deep parts first; each copy goes to the first row with room for it. */
function shelves(tiles: Tile[], items: readonly Item[], bed: Bed, spacing: number): Placement[] | null {
  const order = tiles.toSorted((a, b) => b.depth - a.depth || b.width - a.width);
  const open: { y: number; used: number }[] = [];
  let top = 0;
  const placements: Placement[] = [];
  for (const tile of order) {
    for (let copy = 0; copy < items[tile.item]!.count; copy++) {
      let row = open.find(({ used }) => fits(used + tile.width + spacing, bed.width));
      if (!row) {
        if (!fits(top + tile.depth + spacing, bed.depth)) return null;
        row = { y: top, used: 0 };
        open.push(row);
        top += tile.depth + spacing;
      }
      placements.push({
        item: tile.item,
        x: row.used + spacing / 2 + tile.x,
        y: row.y + spacing / 2 + tile.y,
        angle: tile.angle,
      });
      row.used += tile.width + spacing;
    }
  }
  return placements;
}
