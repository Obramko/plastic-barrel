import assert from 'node:assert/strict';
import { test } from 'vitest';
import { areaOf, boundsOf, heightOf, outlineOf, place } from '../src/outline.ts';
import type { Mesh } from '../src/types.ts';
import { box, bracket, frame, prisms, rect, ring } from './shapes.ts';

const near = (a: number, b: number, within = 0.01) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);

test('a box is a rectangle', () => {
  const outline = outlineOf(box(40, 30));
  assert.equal(outline.length, 1);
  assert.equal(outline[0]!.outer.length, 4);
  assert.deepEqual(boundsOf(outline), [0, 0, 40, 30]);
  near(areaOf(outline), 1200);
});

test('a frame has one hole', () => {
  const outline = outlineOf(frame(60, 50, 5));
  assert.equal(outline.length, 1);
  assert.equal(outline[0]!.holes.length, 1);
  near(areaOf(outline), 60 * 50 - 50 * 40);
});

test('a ring closes although its ends miss each other', () => {
  const outline = outlineOf(ring(40, 24));
  assert.equal(outline.length, 1);
  assert.equal(outline[0]!.holes.length, 1);
  near(areaOf(outline), 32 * Math.sin((2 * Math.PI) / 64) * (20 ** 2 - 12 ** 2));
});

test('overlapping bodies are one outline', () => {
  const outline = outlineOf(bracket(40, 30, 8));
  assert.equal(outline.length, 1);
  assert.equal(outline[0]!.outer.length, 6);
  near(areaOf(outline), 40 * 8 + 22 * 8);
});

test('the direction of triangles does not matter', () => {
  const mesh = box(40, 30);
  const t = Array.from(mesh.triangles);
  for (let i = 0; i < t.length; i += 6) [t[i], t[i + 1]] = [t[i + 1]!, t[i]!];
  near(areaOf(outlineOf({ vertices: mesh.vertices, triangles: t })), 1200);
});

test('a roof wider than its foot is what is seen from above', () => {
  // a pyramid on its tip
  const mesh: Mesh = {
    vertices: [10, 10, 0, 0, 0, 8, 20, 0, 8, 20, 20, 8, 0, 20, 8],
    triangles: [0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 1, 2, 3, 1, 3, 4],
  };
  near(areaOf(outlineOf(mesh)), 400);
});

test('only vertical triangles have no outline', () => {
  assert.deepEqual(outlineOf({ vertices: [0, 0, 0, 0, 0, 5, 0, 0, 2], triangles: [0, 1, 2] }), []);
  assert.deepEqual(outlineOf({ vertices: [0, 0, 0, 9, 9, 0, 0, 0, 5], triangles: [0, 1, 2] }), []);
});

test('separate feet are separate pieces', () => {
  const outline = outlineOf(prisms([rect(0, 0, 10, 10), rect(30, 0, 10, 10)]));
  assert.equal(outline.length, 2);
  near(areaOf(outline), 200);
});

test('a hole with an island keeps both', () => {
  const outline = outlineOf(prisms([
    rect(0, 0, 60, 5), rect(0, 55, 60, 5), rect(0, 5, 5, 50), rect(55, 5, 5, 50), rect(25, 25, 10, 10),
  ]));
  assert.equal(outline.length, 2);
  near(areaOf(outline), 60 * 60 - 50 * 50 + 100);
});

test('a mesh of 200 000 triangles takes less than two seconds', () => {
  const n = 316;
  const vertices: number[] = [];
  const triangles: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) vertices.push(i / 3, j / 3, Math.sin(i) + Math.cos(j));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j;
      triangles.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  const start = performance.now();
  near(areaOf(outlineOf({ vertices, triangles })), (n / 3) ** 2, 0.05);
  assert.ok(performance.now() - start < 2000);
});

test('a damaged mesh is an error that says what is wrong', () => {
  const { vertices, triangles } = box(10, 10);
  assert.throws(() => outlineOf({ vertices: [], triangles: [] }), /vertices/);
  assert.throws(() => outlineOf({ vertices, triangles: [] }), /triangles/);
  assert.throws(() => outlineOf({ vertices, triangles: [0, 1] }), /triangles/);
  assert.throws(() => outlineOf({ vertices, triangles: [0, 1, 8] }), /triangle 0/);
  assert.throws(() => outlineOf({ vertices, triangles: [...Array.from(triangles), 0, 1, -1] }), /triangle 12/);
  assert.throws(() => outlineOf({ vertices: [0, 0, 0, Number.NaN, 0, 0, 0, 5, 0], triangles: [0, 1, 2] }), /vertex 1/);
});

test('height is the distance between the lowest and the highest point', () => {
  assert.equal(heightOf({ vertices: [0, 0, -2, 5, 0, 7, 0, 5, 1], triangles: [0, 1, 2] }), 9);
});

test('a quarter turn is exact', () => {
  const turned = place(outlineOf(box(40, 30)), { item: 0, x: 31, y: 1, angle: 90 });
  assert.deepEqual(boundsOf(turned), [1, 1, 31, 41]);
});
