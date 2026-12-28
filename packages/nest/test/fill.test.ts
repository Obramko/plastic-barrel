import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { faults } from '../src/check.ts';
import { DEFAULTS, type Layout, refusal, type SearchOptions, search, spread } from '../src/fill.ts';
import { boundsOf, outlineOf, place } from '../src/outline.ts';
import type { Bed, Item, Point } from '../src/types.ts';
import { box, bracket, frame, prisms, rect, ring } from './shapes.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../rust/sparrow.wasm', import.meta.url)));
const bed = { width: 230, depth: 230 };
const lBracket: Item[] = [{ outline: outlineOf(bracket(60, 45, 15)), count: 1 }];
const clock = () => performance.now();

/** Runs a search to its end; every layout on the way has to hold and to be better than the one before. */
function best(items: Item[], options: Partial<SearchOptions>, using: WebAssembly.Module | null = module, on: Bed = bed) {
  let last: Layout | null = null;
  for (const layout of search(using, items, on, { ...DEFAULTS, ...options }, clock)) {
    if (!layout) continue;
    assert.deepEqual(faults(items, on, options.spacing ?? 2, layout.placements), []);
    assert.ok(layout.sets > (last?.sets ?? 0));
    items.forEach(({ count }, item) =>
      assert.equal(layout.placements.filter((p) => p.item === item).length, count * layout.sets),
    );
    last = layout;
  }
  return last;
}

test('a count that rows can hold comes from rows', () => {
  const layout = best(lBracket, { sets: { from: 5, to: 5 } });
  assert.equal(layout?.sets, 5);
  assert.equal(layout?.way, 'rows');
});

test('brackets pushed into each other are more than rows hold', () => {
  const without = best(lBracket, {}, null)!;
  assert.equal(without.way, 'bitmap', 'the bitmap already turns some into the mouths of others');
  const layout = best(lBracket, { sets: { from: 1, to: without.sets + 1 } })!;
  assert.equal(layout.sets, without.sets + 1);
  assert.equal(layout.way, 'sparrow');
});

test('a set keeps its parts together', () => {
  const set: Item[] = [{ outline: outlineOf(box(90, 20)), count: 1 }, { outline: outlineOf(ring(30, 10)), count: 3 }];
  assert.ok(best(set, { sets: { from: 1, to: 6 } })!.sets >= 6);
});

test('the group ends in the middle of the bed, or in the corner when asked', () => {
  const middle = best(lBracket, { sets: { from: 1, to: 1 } })!;
  const outline = place(lBracket[0]!.outline, middle.placements[0]!);
  const [x0, y0, x1, y1] = boundsOf(outline);
  assert.ok(Math.abs((x0 + x1) / 2 - 115) < 1e-6 && Math.abs((y0 + y1) / 2 - 115) < 1e-6);
  const corner = best(lBracket, { sets: { from: 1, to: 1 }, centre: false })!;
  assert.ok(boundsOf(place(lBracket[0]!.outline, corner.placements[0]!))[0] < 2);
});

test('the search ends after a while without a better layout, and at the end of its time', () => {
  for (const [limits, longest] of [[{ idleSeconds: 30, seconds: 120 }, 31], [{ idleSeconds: 500, seconds: 120 }, 121]] as const) {
    let now = 0;
    const tick = () => (now += 2); // a false clock: the search believes two milliseconds pass at every look
    const one: Item[] = [{ outline: outlineOf(box(120, 120)), count: 1 }]; // a second one never fits
    const found = [...search(module, one, bed, { ...DEFAULTS, ...limits }, tick)];
    assert.equal(found.filter(Boolean).length, 1);
    assert.ok(found.length > 1);
    assert.ok(now / 1000 <= longest && now / 1000 >= longest - 3, `${now / 1000}`);
  }
}, 30_000); // about 70,000 looks, too many for vitest's five seconds on a busy machine

test('a caller can stop between two attempts', () => {
  const running = search(module, lBracket, bed, DEFAULTS, clock);
  assert.ok(running.next().value);
  assert.equal(running.return(undefined).done, true);
});

test('a part with a hole is laid out like any other', () => {
  const layout = best([{ outline: outlineOf(frame(60, 60, 5)), count: 1 }], { sets: { from: 1, to: 9 } })!;
  assert.equal(layout.sets, 9);
});

const circle = (r: number): Point[] =>
  Array.from({ length: 90 }, (_, i) => [r + r * Math.cos((i * Math.PI) / 45), r + r * Math.sin((i * Math.PI) / 45)]);

test('a round bed is filled up to its edge', () => {
  const round = { width: 200, depth: 200, allowed: [circle(100)] };
  const layout = best([{ outline: outlineOf(box(20, 20)), count: 1 }], {}, module, round)!;
  assert.equal(layout.way, 'bitmap');
  assert.ok(layout.sets >= 50, `${layout.sets} copies`); // 64.9 by area, spacing counted
});

test('an excluded corner stays free', () => {
  const corner = { ...bed, excluded: [rect(0, 0, 18, 28)] };
  const layout = best([{ outline: outlineOf(box(40, 40)), count: 1 }], {}, module, corner)!;
  assert.ok(layout.sets >= 24, `${layout.sets} copies`);
});

test('small parts go into the holes of large ones', () => {
  const nested: Item[] = [{ outline: outlineOf(frame(200, 200, 8)), count: 1 }, { outline: outlineOf(ring(60, 40)), count: 4 }];
  const layout = best(nested, { sets: { from: 1, to: 1 } })!;
  assert.equal(layout.way, 'bitmap');
});

test('a part on separate feet is laid out by the bitmap', () => {
  const feet = outlineOf(prisms([rect(0, 0, 10, 40), rect(50, 0, 10, 40)]));
  const layout = best([{ outline: feet, count: 1 }], {}, module, { width: 100, depth: 100 })!;
  assert.equal(layout.way, 'bitmap');
  assert.ok(layout.sets >= 4, `${layout.sets} copies`);
});

test('counted parts go to as few beds as they need', () => {
  const small = { width: 140, depth: 140 };
  const items: Item[] = [{ outline: outlineOf(box(60, 60)), count: 5 }, { outline: outlineOf(box(20, 20)), count: 3 }];
  const beds = spread(items, small, DEFAULTS)!;
  assert.equal(beds.length, 2);
  for (const placements of beds) assert.deepEqual(faults(items, small, 2, placements), []);
  assert.deepEqual([0, 1].map((item) => beds.flat().filter((p) => p.item === item).length), [5, 3]);
  assert.equal(spread([{ outline: outlineOf(box(139, 139)), count: 1 }], small, DEFAULTS), null);
});

test('a count that does not fit gives no layout', () => {
  assert.equal(best(lBracket, { sets: { from: 60, to: 60 }, seconds: 1 }), null);
});

test('a search that makes no sense is an error', () => {
  const wrong: [Item[], typeof bed, Partial<SearchOptions>][] = [
    [[], bed, {}],
    [[{ outline: [], count: 1 }], bed, {}],
    [[{ ...lBracket[0]!, count: 0 }], bed, {}],
    [lBracket, { width: 0, depth: 100 }, {}],
    [lBracket, bed, { spacing: -1 }],
    [lBracket, bed, { spacing: Number.NaN }],
    [lBracket, bed, { rotations: [] }],
    [lBracket, bed, { sets: { from: 0, to: 4 } }],
    [lBracket, bed, { sets: { from: 5, to: 4 } }],
    [lBracket, bed, { seconds: 0 }],
  ];
  for (const [items, on, options] of wrong) assert.throws(() => best(items, options, null, on), RangeError);
});

test('reasons to refuse a part', () => {
  const options = { spacing: 2, rotations: [0, 90] };
  const tall = { ...bed, height: 40 };
  assert.equal(refusal(outlineOf(box(50, 50)), 5, tall, options), null);
  assert.equal(refusal([], 5, tall, options), 'empty_mesh');
  assert.throws(() => refusal(outlineOf(box(5, 5)), 5, tall, { ...options, rotations: [] }), RangeError);
  assert.equal(refusal(outlineOf(box(50, 50)), 5, { ...tall, excluded: [rect(40, 0, 150, 230), rect(0, 40, 230, 150)] }, options), 'too_large');
  assert.equal(refusal(outlineOf(box(50, 50)), 40.1, tall, options), 'too_tall');
  assert.equal(refusal(outlineOf(box(229, 20)), 5, tall, options), 'too_large');
  assert.equal(refusal(outlineOf(box(228, 228)), 5, tall, options), null);
  assert.equal(refusal(outlineOf(box(5, 100)), 5, { width: 200, depth: 50 }, options), null);
  assert.equal(refusal(outlineOf(box(5, 100)), 5, { width: 200, depth: 50 }, { ...options, rotations: [0] }), 'too_large');
});
