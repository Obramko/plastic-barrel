import { describe, expect, it } from 'vitest';
import {
  type ColourRule,
  type ColourWorld,
  type LotFilament,
  lotMatches,
  materialAccepted,
  resolveRule,
} from './colour-rules.ts';
import type { SpoolmanFilament } from './spoolman.ts';

const filament = (
  id: string,
  material: string,
  colourHex: string | null,
  extra: Partial<SpoolmanFilament> = {},
): SpoolmanFilament => ({
  id,
  name: `Filament ${id}`,
  vendor: null,
  material,
  colourHex,
  multiColourHexes: null,
  multiColourKind: null,
  ...extra,
});

// Three blacks at ΔE 1.6, 4.3 and 9.3 from #000000, a black PETG, a pink and a coextruded filament.
const FILAMENTS = [
  filament('1', 'PLA', '#0a0a0a'),
  filament('2', 'PLA', '#161616'),
  filament('3', 'PLA Matte', '#262626'),
  filament('4', 'PETG', '#0a0a0a'),
  filament('5', 'PLA', '#ff88aa'),
  filament('6', 'PLA', null, {
    multiColourHexes: ['#000000', '#000000'],
    multiColourKind: 'coaxial',
  }),
];
const BLACK = 'black-id';
const PINK = 'pink-id';
const world = (overrides: Partial<ColourWorld> = {}): ColourWorld => ({
  namedFilaments: new Map([
    [BLACK, ['1', '2', '4', '99']],
    [PINK, ['5']],
  ]),
  filaments: FILAMENTS,
  deltaE: 5,
  ...overrides,
});
const namedOf = (id: string) =>
  ({ '1': BLACK, '2': BLACK, '4': BLACK, '99': BLACK, '5': PINK })[id] ?? null;

const rule = (overrides: Partial<ColourRule>): ColourRule => ({
  roleId: 'body',
  materials: null,
  mode: 'any',
  values: [],
  mixing: false,
  ...overrides,
});

describe('materialAccepted', () => {
  it('materials match without regard to case', () => {
    expect(materialAccepted(['PLA'], ' pla ')).toBe(true);
    expect(materialAccepted(['pla', 'PETG'], 'petg')).toBe(true);
    expect(materialAccepted(['PLA'], 'PETG')).toBe(false);
    expect(materialAccepted(null, 'PETG')).toBe(true);
    expect(materialAccepted(['PLA'], null)).toBe(true);
  });
});

describe('resolveRule', () => {
  it('a named colour with two filaments gives one group of both', () => {
    const groups = resolveRule(
      rule({ mode: 'named', values: [PINK, BLACK] }),
      world({
        namedFilaments: new Map([
          [BLACK, ['1', '2']],
          [PINK, ['5']],
        ]),
      }),
    );
    expect(groups).toEqual([['5'], ['1', '2']]);
  });

  it('a hex value near two of three blacks takes those two at 5 and all three at 12', () => {
    const hex = rule({ mode: 'hex', values: ['#000000'], materials: ['PLA', 'PLA Matte'] });
    expect(resolveRule(hex, world())).toEqual([['1', '2']]);
    expect(resolveRule(hex, world({ deltaE: 12 }))).toEqual([['1', '2', '3']]);
  });

  it('a filament no longer in Spoolman stays in its group', () => {
    expect(resolveRule(rule({ mode: 'named', values: [BLACK] }), world())).toEqual([
      ['1', '2', '4', '99'],
    ]);
  });

  it('hex resolves to empty groups without Spoolman', () => {
    expect(
      resolveRule(
        rule({ mode: 'hex', values: ['#000000', '#ff88aa'] }),
        world({ filaments: null }),
      ),
    ).toEqual([[], []]);
  });

  it('black with only PETG keeps only the PETG filament', () => {
    expect(
      resolveRule(rule({ mode: 'named', values: [BLACK], materials: ['PETG'] }), world()),
    ).toEqual([['4', '99']]);
  });

  it('black with PLA and PLA Matte keeps the filaments of both', () => {
    const groups = resolveRule(
      rule({ mode: 'hex', values: ['#000000'], materials: ['pla', 'PLA MATTE'] }),
      world({ deltaE: 12 }),
    );
    expect(groups).toEqual([['1', '2', '3']]);
  });

  it('without the filament list a named rule keeps every filament of the colour', () => {
    expect(
      resolveRule(
        rule({ mode: 'named', values: [BLACK], materials: ['PETG'] }),
        world({ filaments: null }),
      ),
    ).toEqual([['1', '2', '4', '99']]);
  });

  it('any with PLA resolves to null and keeps its materials', () => {
    const any = rule({ mode: 'any', materials: ['PLA'] });
    expect(resolveRule(any, world())).toBeNull();
    expect(any.materials).toEqual(['PLA']);
    expect(resolveRule(null, world())).toBeNull();
  });

  it('a coextruded filament matches no hex value', () => {
    expect(resolveRule(rule({ mode: 'hex', values: ['#000000'] }), world({ deltaE: 30 }))).toEqual([
      ['1', '2', '3', '4'],
    ]);
  });

  it('the filament mode gives one group per filament', () => {
    expect(resolveRule(rule({ mode: 'filament', values: ['2', '5'] }), world())).toEqual([
      ['2'],
      ['5'],
    ]);
  });
});

describe('lotMatches', () => {
  const one = (id: string): LotFilament => ({ kind: 'filaments', filamentIds: [id] });
  const mixed = (...ids: string[]): LotFilament => ({ kind: 'filaments', filamentIds: ids });
  const named = (id: string): LotFilament => ({ kind: 'named', namedColourId: id });
  const unknown: LotFilament = { kind: 'unknown' };
  const matches = (r: ColourRule | null, lot: LotFilament, w = world()) =>
    lotMatches(r, lot, w, namedOf);

  it('a PETG lot does not match a PLA-only rule', () => {
    expect(matches(rule({ materials: ['PLA'] }), one('4'))).toBe(false);
  });

  it('a PETG lot matches a rule of PLA and PETG', () => {
    expect(matches(rule({ materials: ['PLA', 'petg'] }), one('4'))).toBe(true);
  });

  it('a lot of unknown filament passes the materials check', () => {
    expect(matches(rule({ materials: ['PLA'] }), unknown)).toBe(true);
    expect(matches(rule({ materials: ['PETG'] }), named(BLACK))).toBe(true);
    expect(matches(rule({ materials: ['PETG'] }), one('99'))).toBe(true);
  });

  it('one filament: any yes, named when its colour is listed, hex when close enough, filament when listed', () => {
    expect(matches(rule({ mode: 'any' }), one('1'))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [BLACK] }), one('1'))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [PINK] }), one('1'))).toBe(false);
    expect(matches(rule({ mode: 'hex', values: ['#000000'] }), one('2'))).toBe(true);
    expect(matches(rule({ mode: 'hex', values: ['#000000'] }), one('3'))).toBe(false);
    expect(matches(rule({ mode: 'filament', values: ['1'] }), one('1'))).toBe(true);
    expect(matches(rule({ mode: 'filament', values: ['2'] }), one('1'))).toBe(false);
  });

  it('mixed: refused by every mode without mixing', () => {
    for (const mode of ['any', 'named', 'hex', 'filament'] as const) {
      const values = mode === 'named' ? [BLACK] : mode === 'hex' ? ['#000000'] : ['1', '2'];
      expect(matches(rule({ mode, values }), mixed('1', '2')), mode).toBe(false);
    }
  });

  it('mixed: accepted by any with mixing', () => {
    expect(matches(rule({ mode: 'any', mixing: true }), mixed('1', '5'))).toBe(true);
  });

  it('mixed: accepted by named with mixing only when every filament’s colour is listed', () => {
    expect(matches(rule({ mode: 'named', values: [BLACK], mixing: true }), mixed('1', '2'))).toBe(
      true,
    );
    expect(matches(rule({ mode: 'named', values: [BLACK], mixing: true }), mixed('1', '5'))).toBe(
      false,
    );
    expect(
      matches(rule({ mode: 'named', values: [BLACK, PINK], mixing: true }), mixed('1', '5')),
    ).toBe(true);
    expect(matches(rule({ mode: 'hex', values: ['#000000'], mixing: true }), mixed('1', '2'))).toBe(
      true,
    );
    expect(matches(rule({ mode: 'filament', values: ['1'], mixing: true }), mixed('1', '2'))).toBe(
      false,
    );
  });

  it('a named-colour lot: any yes, named when listed, hex no, filament no', () => {
    expect(matches(rule({ mode: 'any' }), named(BLACK))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [BLACK] }), named(BLACK))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [PINK] }), named(BLACK))).toBe(false);
    expect(matches(rule({ mode: 'hex', values: ['#000000'] }), named(BLACK))).toBe(false);
    expect(matches(rule({ mode: 'filament', values: ['1'] }), named(BLACK))).toBe(false);
  });

  it('unknown: any yes, the rest no', () => {
    expect(matches(rule({ mode: 'any' }), unknown)).toBe(true);
    expect(matches(rule({ mode: 'named', values: [BLACK] }), unknown)).toBe(false);
    expect(matches(rule({ mode: 'hex', values: ['#000000'] }), unknown)).toBe(false);
    expect(matches(rule({ mode: 'filament', values: ['1'] }), unknown)).toBe(false);
  });

  it('no rule accepts a mixed lot', () => {
    expect(matches(null, mixed('1', '5'))).toBe(true);
    expect(matches(null, unknown)).toBe(true);
  });
});
