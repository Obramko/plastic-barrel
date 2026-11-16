import { describe, expect, it } from 'vitest';
import {
  applyFilters,
  type Filters,
  groupPlates,
  searchPlates,
  sortChoices,
} from './plateGroups.ts';
import type { PlateChoice, PrinterPlates } from './queries.ts';

const choice = (name: string, change: Partial<PlateChoice> = {}): PlateChoice => ({
  plateId: name,
  plateName: name,
  service: false,
  versionId: `v-${name}`,
  versionNumber: 1,
  thumbnailUrl: null,
  durationS: 3600,
  grams: 10,
  onPrinter: false,
  heldVersion: null,
  parts: [],
  products: [],
  customerIds: [],
  fileName: null,
  spoolFits: null,
  fit: null,
  ...change,
});
const fit = (waitS: number) => ({
  visitAt: '2026-11-07T16:00:00.000Z',
  waitS,
  close: false,
  missedAt: null,
  missedByS: null,
});
const all: Filters = { customerId: '', productId: '', spool: false };
const need = (name: string, partId: string, change = {}): PrinterPlates['needs'][number] => ({
  orderId: `o-${name}`,
  orderName: name,
  customerId: null,
  deadline: null,
  batchId: `b-${name}`,
  batchNumber: 1,
  spoolRefused: false,
  parts: [{ partId, name: partId, remaining: 8 }],
  ...change,
});
const handles = choice('Handles', {
  parts: [{ partId: 'handle', name: 'Wand handle', count: 4 }],
  products: [{ id: 'wand', name: 'Cat wand' }],
  customerIds: ['cafe'],
});
const kit = choice('Kit', {
  parts: [
    { partId: 'handle', name: 'Wand handle', count: 2 },
    { partId: 'clip', name: 'Feather clip', count: 8 },
  ],
  products: [
    { id: 'wand', name: 'Cat wand' },
    { id: 'gift', name: 'Gift set' },
  ],
  fileName: 'wand-kit-x2.gcode',
  spoolFits: false,
});
const kitten = choice('Kitten');

describe('applyFilters', () => {
  it('keeps a customer’s plates', () => {
    expect(applyFilters([handles, kit], { ...all, customerId: 'cafe' })).toEqual([handles]);
  });
  it('keeps a product’s plates', () => {
    expect(applyFilters([handles, kit], { ...all, productId: 'gift' })).toEqual([kit]);
  });
  it('drops what the spool does not fit and keeps what is not known', () => {
    expect(applyFilters([handles, kit], { ...all, spool: true })).toEqual([handles]);
  });
});

describe('sortChoices', () => {
  const near = choice('Near', { fit: fit(600) });
  const far = choice('Far', { fit: fit(6000) });
  const past = choice('Past', { durationS: 90000 });

  it('puts the closest to a visit first and those past the last visit at the end', () => {
    expect(sortChoices([past, far, near], 'visit').map((c) => c.plateName)).toEqual([
      'Near',
      'Far',
      'Past',
    ]);
  });
  it('sorts by length and by name', () => {
    const long = choice('A long one', { durationS: 7200 });
    const short = choice('Short', { durationS: 600 });
    expect(sortChoices([short, long], 'longest')[0]).toBe(long);
    expect(sortChoices([long, short], 'quickest')[0]).toBe(short);
    expect(sortChoices([short, long], 'name')[0]).toBe(long);
  });
  it('sorts by the time from finished prints when a plate has one', () => {
    const slicerLong = choice('Slicer says long', { durationS: 7200, historyS: 3000 });
    const middle = choice('Middle', { durationS: 4000 });
    expect(sortChoices([slicerLong, middle], 'longest')[0]).toBe(middle);
    expect(sortChoices([middle, slicerLong], 'quickest')[0]).toBe(slicerLong);
  });

  it('sorts by what a plate gives of the parts a batch lacks', () => {
    const lacking = need('Wands', 'clip');
    expect(sortChoices([handles, kit], 'covers', lacking)[0]).toBe(kit);
  });
});

describe('groupPlates', () => {
  const plates = [handles, kit, kitten];

  it('lists batches first claim first, with the plates that give their parts', () => {
    const groups = groupPlates(
      'need',
      plates,
      [need('Wands', 'handle'), need('Posts', 'base')],
      all,
    );
    expect(groups.map((group) => [group.key, group.choices.length])).toEqual([
      ['b-Wands', 2],
      ['b-Posts', 0],
    ]);
  });

  it('hides a batch of another customer and one whose colour rules refuse the spool', () => {
    const needs = [
      need('Wands', 'handle', { customerId: 'cafe' }),
      need('Mice', 'handle', { customerId: 'shelter' }),
      need('Posts', 'handle', { customerId: 'cafe', spoolRefused: true }),
    ];
    const groups = groupPlates('need', plates, needs, { ...all, customerId: 'cafe', spool: true });
    expect(groups.map((group) => group.key)).toEqual(['b-Wands']);
  });

  it('puts a plate under each of its products, the rest under no product', () => {
    const groups = groupPlates('products', plates, [], all);
    expect(groups.map((group) => [group.title, group.choices.length])).toEqual([
      ['Cat wand', 2],
      ['Gift set', 1],
      [null, 1],
    ]);
  });

  it('puts a plate under each of its parts, one without parts apart', () => {
    const groups = groupPlates('parts', plates, [], all);
    expect(groups.map((group) => [group.title, group.choices.length])).toEqual([
      ['Feather clip', 1],
      ['Wand handle', 2],
      [null, 1],
    ]);
  });
});

describe('service plates in the groups', () => {
  const sweep = choice('Bed sweep', { service: true });
  const plates = [handles, sweep, kitten];

  it('come in a group of their own after the batches', () => {
    const groups = groupPlates('need', plates, [need('Wands', 'handle')], all);
    expect(groups.map((group) => [group.key, group.service, group.choices])).toEqual([
      ['b-Wands', false, [handles]],
      ['service', true, [sweep]],
    ]);
  });

  it('come after the products and the plates of no product, not among them', () => {
    const groups = groupPlates('products', plates, [], all);
    expect(groups.map((group) => [group.key, group.choices])).toEqual([
      ['wand', [handles]],
      ['none', [kitten]],
      ['service', [sweep]],
    ]);
  });

  it('come after the parts too', () => {
    const groups = groupPlates('parts', plates, [], all);
    expect(groups.map((group) => group.key)).toEqual(['handle', 'none', 'service']);
  });

  it('stay in the one list of all plates', () => {
    expect(groupPlates('all', plates, [], all)).toEqual([
      { key: 'all', title: '', need: null, service: false, choices: plates },
    ]);
  });

  it('make no group when there are none', () => {
    expect(groupPlates('need', [handles], [], all)).toEqual([]);
  });
});

describe('searchPlates', () => {
  const plates = [handles, kit, kitten];

  it('finds by name without a reason', () => {
    expect(searchPlates(plates, 'kitt')).toEqual([{ choice: kitten, why: null }]);
  });
  it('says when a part, a product or a file matched', () => {
    expect(searchPlates(plates, 'feather')).toEqual([
      { choice: kit, why: { kind: 'part', text: 'Feather clip' } },
    ]);
    expect(searchPlates(plates, 'gift')).toEqual([
      { choice: kit, why: { kind: 'product', text: 'Gift set' } },
    ]);
    expect(searchPlates(plates, 'x2.gcode')).toEqual([
      { choice: kit, why: { kind: 'file', text: 'wand-kit-x2.gcode' } },
    ]);
  });
});
