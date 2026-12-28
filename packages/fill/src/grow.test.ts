import assert from 'node:assert/strict';
import { boundsOf, type Outline, type Point } from 'platenest';
import { test } from 'vitest';
import { grow } from './grow.ts';

const rect = (x: number, y: number, w: number, d: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + d],
  [x, y + d],
];

const square: Outline = [{ outer: rect(0, 0, 10, 10), holes: [] }];

test('an outline grows by the brim on every side', () => {
  const [x, y, right, back] = boundsOf(grow(square, 5));
  for (const [value, expected] of [
    [x, -5],
    [y, -5],
    [right, 15],
    [back, 15],
  ] as const) {
    assert.ok(Math.abs(value - expected) < 0.01, `${value} is not ${expected}`);
  }
});

test('a brim fills a hole narrower than two of it and leaves a wider one', () => {
  const holed = (size: number): Outline => [
    { outer: rect(0, 0, 60, 60), holes: [rect(20, 20, size, size).toReversed()] },
  ];
  assert.equal(grow(holed(8), 5)[0]?.holes.length, 0);
  assert.equal(grow(holed(20), 5)[0]?.holes.length, 1);
});

test('two feet become one piece once their brims meet', () => {
  const feet: Outline = [...square, { outer: rect(16, 0, 10, 10), holes: [] }];
  assert.equal(grow(feet, 2).length, 2);
  assert.equal(grow(feet, 4).length, 1);
});

test('no brim leaves the outline as it is', () => {
  assert.equal(grow(square, 0), square);
});
