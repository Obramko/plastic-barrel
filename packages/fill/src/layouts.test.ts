import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { faults, type Outline, type Placement } from '@plastic-barrel/nest';
import { describe, expect, it } from 'vitest';
import { MOST } from './found.ts';
import {
  bedFor,
  type FarmBed,
  layouts,
  type SearchEvent,
  type SearchItem,
  type SearchTask,
} from './layouts.ts';

const clock = () => performance.now();
const rectangle = (width: number, depth: number, maxHeight: number): FarmBed => ({
  shape: 'rectangle',
  width,
  depth,
  originX: 0,
  originY: 0,
  maxHeight,
  polygon: [],
  exclude: [],
});
const settings = {
  printable_area: ['0x0', '100x0', '100x100', '0x100'],
  printable_height: '200',
  filament_type: ['PLA'],
};

const polygon = (outer: Array<[number, number]>): Outline => [{ outer, holes: [] }];
const box = (width: number, depth: number): Outline =>
  polygon([
    [0, 0],
    [width, 0],
    [width, depth],
    [0, depth],
  ]);
const bracket = polygon([
  [0, 0],
  [40, 0],
  [40, 10],
  [10, 10],
  [10, 30],
  [0, 30],
]);
const item = (outline: Outline, overrides: Partial<SearchItem> = {}): SearchItem => ({
  outline,
  height: 10,
  filaments: [1],
  count: 1,
  ...overrides,
});

function run(overrides: Partial<SearchTask>, module: WebAssembly.Module | null = null) {
  const task: SearchTask = {
    settings,
    farmBed: null,
    items: [item(box(30, 30))],
    spacing: 2,
    counts: [],
    upTo: 0,
    known: null,
    seed: 1,
    ...overrides,
  };
  const events: SearchEvent[] = [...layouts(task, module, clock)];
  const beds = new Map<number, Placement[]>();
  for (const event of events) {
    if (event.kind !== 'layout') continue;
    beds.set(event.sets, event.placements);
    const bed = bedFor(task.settings, task.farmBed).bed;
    expect(faults(task.items, bed, task.spacing, event.placements)).toEqual([]);
    task.items.forEach(({ count }, index) => {
      const copies = event.placements.filter((placement) => placement.item === index);
      expect(copies).toHaveLength(count * event.sets);
    });
  }
  return { events, beds, end: events.at(-1) };
}

describe('layouts', () => {
  it('gives the wanted counts first and then the largest', () => {
    const { events, beds, end } = run({ counts: [5, 1, 20], upTo: MOST });
    expect(events[0]).toMatchObject({ kind: 'bed', offset: [0, 0] });
    expect(events.slice(1, 3)).toMatchObject([{ sets: 1 }, { sets: 5 }]);
    // Three by three squares of 30 mm; the 20th never fits.
    expect(Math.max(...beds.keys())).toBe(9);
    expect(beds.has(20)).toBe(false);
    expect(end).toEqual({ kind: 'end', dense: false });
  });

  it('stops at the counts when the largest is not wanted', () => {
    const { beds, end } = run({ counts: [1, 5], upTo: 5 });
    expect([...beds.keys()]).toEqual([1, 5]);
    expect(end).toEqual({ kind: 'end', dense: false });
  });

  it('takes a count out of the known layout when it comes later', () => {
    const { beds } = run({ upTo: MOST });
    const placements = beds.get(9) as Placement[];
    const later = run({ counts: [7], known: { sets: 9, placements } });
    expect([...later.beds.keys()]).toEqual([7]);
    expect(later.end).toEqual({ kind: 'end', dense: true });
  });

  it('starts one above the known layout', () => {
    const { beds } = run({ counts: [5], upTo: 5 });
    const placements = beds.get(5) as Placement[];
    const more = run({ upTo: MOST, known: { sets: 5, placements } });
    expect(Math.min(...more.beds.keys())).toBeGreaterThan(5);
    expect(Math.max(...more.beds.keys())).toBe(9);
  });

  it('keeps sets whole', () => {
    const items = [item(box(40, 40)), item(box(10, 10), { count: 3 })];
    expect(Math.max(...run({ items, upTo: MOST }).beds.keys())).toBe(4);
  });

  it('the denser search finds more brackets than the bitmap', { timeout: 30_000 }, () => {
    const module = new WebAssembly.Module(
      readFileSync(new URL(import.meta.resolve('@plastic-barrel/nest/sparrow.wasm'))),
    );
    const without = Math.max(...run({ items: [item(bracket)], upTo: 10 }).beds.keys());
    const { beds, end } = run({ items: [item(bracket)], upTo: 10 }, module);
    expect(Math.max(...beds.keys())).toBeGreaterThanOrEqual(without);
    expect(beds.has(10)).toBe(true);
    expect(end).toEqual({ kind: 'end', dense: true });
  });

  it('says why a printer cannot take the parts', () => {
    const refused = (overrides: Partial<SearchTask>) => run({ upTo: MOST, ...overrides }).end;
    expect(refused({ items: [item(box(9, 9)), item(box(101, 9))] })).toEqual({
      kind: 'refused',
      reason: 'too_large',
      part: 1,
    });
    expect(refused({ items: [item(box(9, 9), { height: 201 })] })).toMatchObject({
      reason: 'too_tall',
      part: 0,
    });
    expect(refused({ items: [item(box(9, 9), { filaments: [2] })] })).toMatchObject({
      reason: 'filaments',
      part: null,
    });
    expect(refused({ settings: { ...settings, spiral_mode: '1' } })).toMatchObject({
      reason: 'spiral',
    });
  });
});

describe('bedFor', () => {
  it('cuts the bed of the settings to the half the profile prints on', () => {
    const half = { ...rectangle(45, 100, 150), originX: 55, polygon: [] };
    const { bed, offset } = bedFor(settings, half);
    expect(bed).toMatchObject({ width: 45, depth: 100, height: 150, allowed: [], excluded: [] });
    expect(offset).toEqual([55, 0]);
  });

  it('counts from the corner of a bed whose zero is in the middle', () => {
    const centred = { ...settings, printable_area: ['-50x-50', '50x-50', '50x50', '-50x50'] };
    const left = { ...rectangle(40, 100, 200), originX: -50, originY: -50, polygon: [] };
    expect(bedFor(centred, left)).toMatchObject({ bed: { width: 40, depth: 100 }, offset: [0, 0] });
  });

  it('keeps the corner clear that the profile excludes', () => {
    const exclude = [
      [55, 0],
      [65, 0],
      [65, 10],
      [55, 10],
    ];
    const half = { ...rectangle(45, 100, 150), originX: 55, polygon: [], exclude };
    expect(bedFor(settings, half as never).bed.excluded).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ]);
  });
});
