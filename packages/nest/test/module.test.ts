import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { attempt } from '../src/module.ts';

const wasm = new URL('../rust/sparrow.wasm', import.meta.url);
const module = new WebAssembly.Module(readFileSync(wasm));
const clock = () => performance.now();
const request = {
  items: [{ outline: [[0, 0], [40, 0], [40, 40], [0, 40]] as [number, number][], count: 4 }],
  width: 100, height: 100, spacing: 2, rotations: [0, 90, 180, 270], seconds: 10, seed: 1,
};

test('an attempt gives a layout', () => {
  const { width, placements } = attempt(module, request, clock);
  assert.ok(width! <= 100);
  assert.equal(placements.length, 4);
  assert.deepEqual(Object.keys(placements[0]!).sort(), ['angle', 'item', 'x', 'y']);
});

test('an attempt that finds nothing gives no layout', () => {
  assert.deepEqual(attempt(module, { ...request, items: [{ ...request.items[0]!, count: 7 }], seconds: 0.2 }, clock), {
    width: null, placements: [],
  });
});

test('the time of an attempt is that of the given clock', () => {
  let now = 0;
  const start = performance.now();
  attempt(module, { ...request, items: [{ ...request.items[0]!, count: 7 }], seconds: 3000 }, () => (now += 1000));
  assert.ok(performance.now() - start < 5000);
});

test('what the module refuses is an error with its reason', () => {
  assert.throws(() => attempt(module, { ...request, spacing: -1 }, clock), /spacing/);
});

test('a module that stops half way is an error', () => {
  // (module (memory (export "memory") 1) (func (export "_start") unreachable))
  const broken = new WebAssembly.Module(new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 3, 1, 0, 1, 7, 19, 2, 6, 109, 101, 109, 111, 114, 121,
    2, 0, 6, 95, 115, 116, 97, 114, 116, 0, 0, 10, 5, 1, 3, 0, 0, 11,
  ]));
  assert.throws(() => attempt(broken, request, clock), Error);
});
