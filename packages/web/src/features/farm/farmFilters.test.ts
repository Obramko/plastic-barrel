import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { cell, FARM_LOCATION, place, printer } from '../../test/fixtures.ts';
import {
  activeFilters,
  type FilterFacts,
  liveSearch,
  matches,
  NONE,
  type StateGroup,
  stateCounts,
  stateGroup,
  walkSearch,
} from './farmFilters.ts';
import { walkList } from './farmOrder.ts';

const GARAGE = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Garage' };
const WINDOW_RACK = '00000000-0000-4000-8000-0000000000c2';
const catTower = place({ rows: 2, columns: 2 });
const windowRack = place({
  id: WINDOW_RACK,
  name: 'Window rack',
  rows: 1,
  columns: 2,
  sort: 1,
  locationId: GARAGE.id,
});
const places = [catTower, windowRack];

interface Cat {
  view: PrinterView;
  model: string | null;
  group: StateGroup;
}

function cat(
  name: string,
  where: PrinterView['place'],
  model: string | null,
  group: StateGroup,
  tags: string[] = [],
): Cat {
  const location = where?.id === WINDOW_RACK ? GARAGE : FARM_LOCATION;
  return { view: printer({ id: name, name, place: where, location, tags }), model, group };
}

const rack = (column: number) => ({ id: WINDOW_RACK, name: 'Window rack', row: 0, column });
const cats = [
  cat('Mittens', cell(0, 0), 'tabby', 'printing'),
  cat('Whiskers', cell(0, 1), 'tabby', 'idle', ['tall']),
  cat('Fluffy', cell(1, 0), 'calico', 'finished'),
  cat('Tigger', rack(0), 'tabby', 'idle', ['tall']),
  cat('Snowball', rack(1), null, 'offline'),
  cat('Socks', null, 'calico', 'idle'),
];
const printers = cats.map((one) => one.view);
const facts: FilterFacts = {
  modelOf: (view) => cats.find((one) => one.view.id === view.id)?.model ?? null,
  groupOf: (view) => cats.find((one) => one.view.id === view.id)?.group ?? 'idle',
};
const names = (list: readonly PrinterView[]) => list.map((view) => view.name);
const ALL = ['Mittens', 'Whiskers', 'Fluffy', 'Tigger', 'Snowball', 'Socks'];

describe('stateGroup', () => {
  it('folds the tile states into the eight groups', () => {
    expect(stateGroup('measuring_bed')).toBe('printing');
    expect(stateGroup('overrun')).toBe('printing');
    expect(stateGroup('filament_stuck')).toBe('paused');
    expect(stateGroup('stray_heat')).toBe('check');
    expect(stateGroup('finished')).toBe('finished');
  });
});

describe('walkSearch', () => {
  it('keeps the four filters and drops the rest', () => {
    expect(
      walkSearch({ place: 'p', model: 'm', state: 'idle,finished', tag: 't', page: '2' }),
    ).toEqual({ place: 'p', model: 'm', state: 'finished,idle', tag: 't' });
  });

  it('keeps only known states, once each, and drops an empty list', () => {
    expect(walkSearch({ state: 'idle,sleeping,idle' })).toEqual({ state: 'idle' });
    expect(walkSearch({ state: 'sleeping' })).toEqual({});
    expect(walkSearch({ tag: '', model: 7 })).toEqual({});
  });
});

describe('matches', () => {
  const shown = (search: Parameters<typeof matches>[1]) =>
    names(printers.filter((view) => matches(view, search, facts)));

  it('narrows by a place, a location or the unplaced', () => {
    expect(shown({ place: WINDOW_RACK })).toEqual(['Tigger', 'Snowball']);
    expect(shown({ place: FARM_LOCATION.id })).toEqual(['Mittens', 'Whiskers', 'Fluffy', 'Socks']);
    expect(shown({ place: NONE })).toEqual(['Socks']);
  });

  it('narrows by a model or no model', () => {
    expect(shown({ model: 'calico' })).toEqual(['Fluffy', 'Socks']);
    expect(shown({ model: NONE })).toEqual(['Snowball']);
  });

  it('takes any of the ticked states, together with the other filters', () => {
    expect(shown({ state: 'finished,idle' })).toEqual(['Whiskers', 'Fluffy', 'Tigger', 'Socks']);
    expect(shown({ state: 'finished,idle', model: 'tabby', tag: 'tall' })).toEqual([
      'Whiskers',
      'Tigger',
    ]);
  });
});

describe('liveSearch', () => {
  it('drops values that no longer exist and keeps the rest', () => {
    expect(
      liveSearch(
        { place: 'gone', model: 'gone', tag: 'round', state: 'idle' },
        printers,
        places,
        facts,
      ),
    ).toEqual({ state: 'idle' });
    expect(
      liveSearch({ place: GARAGE.id, model: NONE, tag: 'tall' }, printers, places, facts),
    ).toEqual({ place: GARAGE.id, model: NONE, tag: 'tall' });
  });

  it('keeps a place with no printer, which the place filter offers', () => {
    const empty = place({ id: '00000000-0000-4000-8000-0000000000c3', name: 'Shelf', sort: 2 });
    expect(liveSearch({ place: empty.id }, printers, [...places, empty], facts)).toEqual({
      place: empty.id,
    });
  });
});

describe('activeFilters', () => {
  it('counts the filters in use', () => {
    expect(activeFilters({})).toBe(0);
    expect(activeFilters({ state: 'idle,finished', tag: 'tall' })).toBe(2);
  });
});

describe('stateCounts', () => {
  it('counts each group with the other filters applied', () => {
    const counts = stateCounts(printers, { model: 'tabby', state: 'idle' }, facts);
    expect(counts.get('idle')).toBe(2);
    expect(counts.get('printing')).toBe(1);
    expect(counts.get('finished')).toBe(0);
  });
});

describe('walkList with filters', () => {
  it('walks the filtered printers in the farm order', () => {
    expect(names(walkList(printers, places, { state: 'idle' }, facts))).toEqual([
      'Whiskers',
      'Tigger',
      'Socks',
    ]);
  });

  it('keeps its own printer in its place when it no longer matches', () => {
    expect(names(walkList(printers, places, { state: 'idle' }, facts, 'Fluffy'))).toEqual([
      'Whiskers',
      'Fluffy',
      'Tigger',
      'Socks',
    ]);
  });

  it('walks the whole farm when no printer matches', () => {
    expect(names(walkList(printers, places, { state: 'paused' }, facts, 'Fluffy'))).toEqual(ALL);
  });
});
