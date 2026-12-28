import assert from 'node:assert/strict';
import { test } from 'vitest';
import { faults } from '../src/check.ts';
import { outlineOf } from '../src/outline.ts';
import type { Item, Placement, Point } from '../src/types.ts';
import { box, bracket, frame, prisms, rect } from './shapes.ts';

const bed = { width: 100, depth: 100 };
const items: Item[] = [
  { outline: outlineOf(box(20, 10)), count: 2 },
  { outline: outlineOf(frame(60, 60, 5)), count: 1 },
];
const at = (item: number, x: number, y: number, angle = 0): Placement => ({ item, x, y, angle });
const says = (found: string[], what: RegExp) => assert.ok(found.some((f) => what.test(f)), `${what}: ${found}`);

test('a good layout has no faults', () => {
  assert.deepEqual(faults(items, bed, 2, [at(0, 1, 1), at(0, 1, 13), at(0, 40, 1, 90)]), []);
});

test('a gap below the spacing is a fault', () => {
  says(faults(items, bed, 2, [at(0, 1, 1), at(0, 1, 12.5)]), /gap 1\.500/);
});

test('an overlap is a fault', () => {
  says(faults(items, bed, 2, [at(0, 1, 1), at(0, 5, 5)]), /overlap/);
  says(faults(items, bed, 2, [at(0, 1, 1), at(0, 1, 1)]), /overlap/);
});

test('a part swallowed by another is a fault although their edges are far apart', () => {
  const big: Item[] = [{ outline: outlineOf(box(80, 80)), count: 1 }, { outline: outlineOf(box(10, 10)), count: 1 }];
  says(faults(big, bed, 2, [at(0, 1, 1), at(1, 40, 40)]), /overlap/);
  says(faults(big, bed, 2, [at(1, 40, 40), at(0, 1, 1)]), /overlap/);
});

test('a part in the hole of a frame is fine, one under its wall is not', () => {
  assert.deepEqual(faults(items, bed, 2, [at(1, 1, 1), at(0, 20, 20)]), []);
  says(faults(items, bed, 2, [at(1, 1, 1), at(0, 7, 20)]), /gap 1\.000/);
});

test('a foot inside the mouth of a bracket is measured, not its bounding box', () => {
  const pair: Item[] = [{ outline: outlineOf(bracket(40, 40, 8)), count: 1 }, { outline: outlineOf(box(10, 10)), count: 1 }];
  assert.deepEqual(faults(pair, bed, 2, [at(0, 1, 1), at(1, 20, 20)]), []);
});

test('every piece of a part counts', () => {
  const feet: Item[] = [{ outline: outlineOf(prisms([rect(0, 0, 10, 10), rect(30, 0, 10, 10)])), count: 1 }, items[0]!];
  assert.deepEqual(faults(feet, bed, 2, [at(0, 1, 1), at(1, 25, 1, 90)]), []);
  says(faults(feet, bed, 2, [at(0, 1, 1), at(1, 20, 1)]), /overlap/);
});

test('half the spacing is kept to the edge', () => {
  says(faults(items, bed, 2, [at(0, 0.5, 1)]), /edge/);
  says(faults(items, bed, 2, [at(0, 90, 1)]), /edge/);
  assert.deepEqual(faults(items, bed, 2, [at(0, 79, 89)]), []);
});

test('a copy stays inside the allowed area and off the excluded one', () => {
  const strip = { ...bed, allowed: [rect(10, 0, 40, 100)] };
  assert.deepEqual(faults(items, strip, 2, [at(0, 11, 1)]), []);
  says(faults(items, strip, 2, [at(0, 10.5, 1)]), /copy 0/);
  says(faults(items, strip, 2, [at(0, 60, 1)]), /copy 0/);
  const pin = { ...bed, excluded: [rect(20, 20, 2, 2)] };
  says(faults([{ outline: outlineOf(box(50, 50)), count: 1 }], pin, 2, [at(0, 1, 1)]), /copy 0/);
  says(faults(items, pin, 2, [at(0, 22.5, 20)]), /copy 0/);
  assert.deepEqual(faults(items, pin, 2, [at(0, 23, 20)]), []);
  const slope = { ...bed, allowed: [[[0, 0], [100, 0], [0, 100]] as Point[]] };
  says(faults(items, slope, 2, [at(0, 60, 9)]), /copy 0/); // its corner is 0.7 mm from the slope
  assert.deepEqual(faults(items, slope, 2, [at(0, 60, 8.5)]), []);
  assert.deepEqual(faults(items, pin, 2, [at(1, 1, 1)]), [], 'the pin stands in the hole of the frame');
});

test('without spacing parts may touch', () => {
  assert.deepEqual(faults(items, bed, 0, [at(0, 0, 0), at(0, 20, 0), at(0, 0, 10)]), []);
  says(faults(items, bed, 0, [at(0, 0, 0), at(0, 19, 0)]), /overlap/);
});

test('a position that is not a number is a fault', () => {
  says(faults(items, bed, 2, [at(0, Number.NaN, 1)]), /number/);
});
