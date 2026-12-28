import assert from 'node:assert/strict';
import { test } from 'vitest';
import { faults } from '../src/check.ts';
import { outlineOf } from '../src/outline.ts';
import { rows } from '../src/rows.ts';
import type { Item } from '../src/types.ts';
import { box } from './shapes.ts';

const quarters = [0, 90, 180, 270];
const boxes = (...sizes: [w: number, d: number, count: number][]): Item[] =>
  sizes.map(([w, d, count]) => ({ outline: outlineOf(box(w, d)), count }));

function lays(items: Item[], side: number, spacing: number, rotations = quarters) {
  const bed = { width: side, depth: side };
  const placements = rows(items, bed, spacing, rotations);
  if (placements) assert.deepEqual(faults(items, bed, spacing, placements), []);
  return placements?.length ?? null;
}

test('copies stand in straight rows', () => {
  assert.equal(lays(boxes([30, 12, 21]), 100, 2), 21);
  assert.equal(lays(boxes([30, 12, 22]), 100, 2), null);
});

test('an exact fit is found', () => {
  assert.equal(lays(boxes([50, 50, 4]), 100, 0), 4);
  assert.equal(lays(boxes([50, 50, 4]), 104, 2), 4);
  assert.equal(lays(boxes([50, 50, 4]), 103.9, 2), null);
});

test('parts are turned when more of them fit that way', () => {
  assert.equal(lays(boxes([48, 30, 7]), 100, 2, [0]), null);
  assert.equal(lays(boxes([48, 30, 6]), 100, 2, [0]), 6);
  assert.equal(lays(boxes([30, 48, 6]), 100, 2, [90]), 6);
  assert.equal(lays(boxes([10, 90, 1]), 100, 2, [90]), 1);
});

test('a set of two sizes', () => {
  assert.equal(lays(boxes([40, 40, 2], [20, 10, 6]), 100, 2), 8);
});

test('a part larger than the bed has no rows', () => {
  assert.equal(lays(boxes([120, 10, 1]), 100, 2), null);
});
