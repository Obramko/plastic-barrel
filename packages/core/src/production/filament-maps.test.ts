import { describe, expect, it } from 'vitest';
import { combinationOf, compatibility } from './filament-maps.ts';
import type { SpoolmanFilament } from './spoolman.ts';

const filament = (overrides: Partial<SpoolmanFilament>): SpoolmanFilament => ({
  id: '1',
  name: 'Cat PLA Black',
  vendor: null,
  material: 'PLA',
  colourHex: '#000000',
  multiColourHexes: null,
  multiColourKind: null,
  ...overrides,
});

describe('compatibility', () => {
  it('compatibility is unknown for a profile without links', () => {
    expect(compatibility(undefined, '1')).toBe('unknown');
    expect(compatibility([], '1')).toBe('unknown');
  });

  it('linked and not linked', () => {
    expect(compatibility(['1', '2'], '2')).toBe('linked');
    expect(compatibility(['1', '2'], '3')).toBe('not_linked');
  });
});

describe('combinationOf', () => {
  it('tells single colours from combinations of colours and their kind', () => {
    expect(combinationOf(filament({}))).toBe('single');
    const tabby = filament({
      colourHex: null,
      multiColourHexes: ['#000000', '#ff8800'],
      multiColourKind: 'coaxial',
    });
    expect(combinationOf(tabby)).toBe('coaxial:#000000,#ff8800');
    expect(combinationOf({ ...tabby, multiColourKind: 'longitudinal' })).toBe(
      'longitudinal:#000000,#ff8800',
    );
  });
});
