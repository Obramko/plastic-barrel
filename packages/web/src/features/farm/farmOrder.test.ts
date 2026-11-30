import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { cell, place, printer } from '../../test/fixtures.ts';
import type { FilterFacts } from './farmFilters.ts';
import { around, farmOrder, successor, walkList, walkSearch } from './farmOrder.ts';

const facts: FilterFacts = { modelOf: () => null, groupOf: () => 'idle' };

const WINDOW_RACK = '00000000-0000-4000-8000-0000000000c2';
const catTower = place({ rows: 2, columns: 2 });
const windowRack = place({ id: WINDOW_RACK, name: 'Window rack', rows: 1, columns: 2, sort: 1 });
const places = [catTower, windowRack];

function cat(name: string, place: PrinterView['place'], tags: string[] = []): PrinterView {
  return printer({ id: name, name, place, tags });
}

const mittens = cat('Mittens', cell(0, 0));
const whiskers = cat('Whiskers', cell(0, 1), ['tall']);
const fluffy = cat('Fluffy', cell(1, 0));
const tigger = cat('Tigger', { id: WINDOW_RACK, name: 'Window rack', row: 0, column: 0 }, ['tall']);
const snowball = cat('Snowball', { id: WINDOW_RACK, name: 'Window rack', row: 0, column: 1 });
const socks = cat('Socks', null);
const shuffled = [socks, snowball, fluffy, mittens, tigger, whiskers];

const names = (list: readonly PrinterView[]) => list.map((view) => view.name);
const ALL = ['Mittens', 'Whiskers', 'Fluffy', 'Tigger', 'Snowball', 'Socks'];

describe('farmOrder', () => {
  it('puts places in their order, cells row by row, then the unplaced by name', () => {
    expect(names(farmOrder(shuffled, places))).toEqual(ALL);
  });
});

describe('walkList', () => {
  it('narrows the list by the tag', () => {
    expect(names(walkList(shuffled, places, { tag: 'tall' }, facts))).toEqual([
      'Whiskers',
      'Tigger',
    ]);
  });

  it('ignores a tag no printer has', () => {
    expect(names(walkList(shuffled, places, { tag: 'round' }, facts))).toEqual(ALL);
  });

  it('keeps a printer outside the tag in its place among the tagged ones', () => {
    expect(names(walkList(shuffled, places, { tag: 'tall' }, facts, 'Mittens'))).toEqual([
      'Mittens',
      'Whiskers',
      'Tigger',
    ]);
  });
});

describe('around', () => {
  it('wraps at both ends', () => {
    const { before, after } = around(farmOrder(shuffled, places), 'Mittens', 1);
    expect(names(before)).toEqual(['Socks']);
    expect(names(after)).toEqual(['Whiskers']);
  });

  it('stops a side before it comes back to the current printer', () => {
    const { before, after } = around([mittens, whiskers, fluffy], 'Whiskers', 2);
    expect(names(before)).toEqual(['Mittens', 'Fluffy']);
    expect(names(after)).toEqual(['Fluffy', 'Mittens']);
  });

  it('names the only other printer on both sides', () => {
    const { before, after } = around([whiskers, tigger], 'Whiskers', 1);
    expect(names(before)).toEqual(['Tigger']);
    expect(names(after)).toEqual(['Tigger']);
  });

  it('has no neighbours for a printer outside the list', () => {
    expect(around([whiskers, tigger], 'Mittens', 1)).toEqual({ before: [], after: [] });
  });
});

describe('successor', () => {
  it('takes the next printer still in the list', () => {
    expect(successor(['Mittens', 'Whiskers', 'Fluffy'], ['Mittens', 'Fluffy'], 'Whiskers')).toBe(
      'Fluffy',
    );
  });

  it('wraps and falls back to the first', () => {
    expect(successor(['Mittens', 'Whiskers', 'Fluffy'], ['Whiskers'], 'Fluffy')).toBe('Whiskers');
    expect(successor(['Mittens'], ['Tigger', 'Socks'], 'Fluffy')).toBe('Tigger');
  });

  it('is null for an empty list', () => {
    expect(successor(['Mittens', 'Whiskers'], [], 'Whiskers')).toBeNull();
  });
});

describe('walkSearch', () => {
  it('keeps a tag and drops everything else', () => {
    expect(walkSearch({ tag: 'tall', cat: 'Socks' })).toEqual({ tag: 'tall' });
    expect(walkSearch({ tag: '' })).toEqual({});
    expect(walkSearch({ tag: 5 })).toEqual({});
    expect(walkSearch({ tag: 'x'.repeat(101) })).toEqual({});
  });
});
