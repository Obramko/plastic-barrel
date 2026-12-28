import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Bits, bitmap, dilate, raster, runsOf } from '../src/bitmap.ts';
import { faults } from '../src/check.ts';
import { outlineOf } from '../src/outline.ts';
import type { Point } from '../src/types.ts';
import { box, bracket, rect, ring } from './shapes.ts';

const show = (bits: Bits) =>
  Array.from({ length: bits.height }, (_, y) => Array.from({ length: bits.width }, (_, x) => (bits.has(x, y) ? '#' : '.')).join(''));

test('a pixel counts when any of its inside is covered', () => {
  assert.deepEqual(show(raster([rect(1, 1, 2, 1)], 4, 3)), ['....', '.##.', '....'], 'edges on the grid are exact');
  assert.deepEqual(show(raster([rect(1.1, 1, 2, 1)], 4, 3)), ['....', '.###', '....']);
  assert.deepEqual(show(raster([[[0, 0], [4, 0], [0, 4]]], 4, 4)), ['####', '###.', '##..', '#...']);
  assert.deepEqual(show(raster([rect(0.4, 0.4, 0.1, 0.1)], 2, 1)), ['#.'], 'however small');
});

test('a hole is free where a whole pixel is', () => {
  const hole = rect(1, 1, 2.5, 1).toReversed();
  assert.deepEqual(show(raster([rect(0, 0, 5, 3), hole], 5, 3)), ['#####', '#..##', '#####']);
});

test('growing by a shape is what every pair of pixels gives', () => {
  const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const next = random(7);
  for (let round = 0; round < 20; round++) {
    const make = (width: number, height: number) => {
      const bits = new Bits(width, height);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (next() < 0.4) bits.fill(x, x + 1, y);
      return bits;
    };
    const [a, b] = [make(1 + Math.floor(next() * 70), 5), make(1 + Math.floor(next() * 40), 4)];
    const [dx, dy] = [Math.floor(next() * 40) - 20, Math.floor(next() * 6) - 3];
    const grown = new Bits(80, 9);
    dilate(grown, a, runsOf(b), dx, dy);
    const expected = new Bits(80, 9);
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (a.has(x, y)) {
      for (let v = 0; v < b.height; v++) for (let u = 0; u < b.width; u++) if (b.has(u, v)) {
        const [px, py]: Point = [x + u + dx, y + v + dy];
        if (px >= 0 && px < 80 && py >= 0 && py < 9) expected.fill(px, px + 1, py);
      }
    }
    assert.deepEqual(show(grown), show(expected));
  }
});

test('the first free pixel of a row', () => {
  const bits = new Bits(70, 2);
  bits.fill(0, 65, 0);
  bits.fill(0, 70, 1);
  assert.deepEqual([bits.firstFree(0), bits.firstFree(1)], [65, -1]);
});

test('a layout from the bitmap holds on the exact outlines, at any angle and spacing', () => {
  const bed = { width: 150, depth: 130.3, excluded: [[[70, 60], [80, 65], [66, 71]] as Point[]] };
  const items = [box(17.3, 9.1), bracket(41, 33, 7), ring(24, 10)].map((mesh, i) => ({ outline: outlineOf(mesh), count: 3 - i }));
  for (const spacing of [0, 0.3, 2, 5]) {
    for (const rotations of [[0, 90], [0, 15, 37, 200]]) {
      const layouts = [...bitmap(items, bed, { spacing, rotations, sets: { from: 1, to: 9 } })];
      assert.ok(layouts.length > 0);
      for (const { placements } of layouts) assert.deepEqual(faults(items, bed, spacing, placements), []);
    }
  }
});
