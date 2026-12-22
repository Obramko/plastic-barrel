import { describe, expect, it } from 'vitest';
import { combinationOf, compatibility, filterFilaments } from './filament-maps.ts';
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

describe('filterFilaments', () => {
  const glow = { id: 'glow-id', builtin: 'glow', name: null } as const;
  const list = [filament({ id: '1' }), filament({ id: '2' }), filament({ id: '3' })];
  const find = (
    search: string,
    effect: { id: string; builtin: 'glow' | null; name: string | null },
  ) =>
    filterFilaments(
      list,
      () => null,
      (id) => ({ effect: id === '2' ? effect : null, ordinary: id === '3' }),
      { search },
    ).map((one) => one.id);

  it('says each filament’s effect, and whether a person called it ordinary', () => {
    const [plain, glowing, ordinary] = filterFilaments(
      list,
      () => null,
      (id) => ({ effect: id === '2' ? glow : null, ordinary: id === '3' }),
      {},
    );
    expect(plain).toMatchObject({ effect: null, ordinary: false });
    expect(glowing).toMatchObject({ effect: glow, ordinary: false });
    expect(ordinary).toMatchObject({ effect: null, ordinary: true });
  });

  it('finds a filament by its effect in either language, and by the name a person gave it', () => {
    expect(find('світн', glow)).toEqual(['2']);
    expect(find('GLOW', glow)).toEqual(['2']);
    expect(find('night', { ...glow, name: 'Night light' })).toEqual(['2']);
    expect(find('glow', { ...glow, name: 'Night light' })).toEqual([]);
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
