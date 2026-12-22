import { describe, expect, it } from 'vitest';
import {
  type ColourRule,
  type ColourWorld,
  type LotFilament,
  lotMatches,
  materialAccepted,
  resolveRule,
} from './colour-rules.ts';
import { ORDINARY } from './effects.ts';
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
  effects: new Map(),
  ...overrides,
});
const namedOf = (id: string) =>
  ({ '1': BLACK, '2': BLACK, '4': BLACK, '99': BLACK, '5': PINK })[id] ?? null;

const rule = (overrides: Partial<ColourRule>): ColourRule => ({
  roleId: 'body',
  materials: null,
  mode: 'any',
  values: [],
  effects: null,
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

  it('mixed: accepted when the rule accepts every filament, as after a spool change', () => {
    expect(matches(rule({ mode: 'any' }), mixed('1', '5'))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [BLACK] }), mixed('1', '2'))).toBe(true);
    expect(matches(rule({ mode: 'named', values: [BLACK] }), mixed('1', '5'))).toBe(false);
    expect(matches(rule({ mode: 'named', values: [BLACK, PINK] }), mixed('1', '5'))).toBe(true);
    expect(matches(rule({ mode: 'hex', values: ['#000000'] }), mixed('1', '2'))).toBe(true);
    expect(matches(rule({ mode: 'filament', values: ['1', '2'] }), mixed('1', '2'))).toBe(true);
    expect(matches(rule({ mode: 'filament', values: ['1'] }), mixed('1', '2'))).toBe(false);
    expect(matches(rule({ materials: ['PLA'] }), mixed('1', '4'))).toBe(false);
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

describe('effects in a rule', () => {
  const [MATTE, GLOW] = ['matte-id', 'glow-id'];
  // Filament 1 is not marked, 2 was called ordinary, 3 is matte and 5 glows.
  const marked = (overrides: Partial<ColourWorld> = {}) =>
    world({
      effects: new Map([
        ['2', ORDINARY],
        ['3', MATTE],
        ['5', GLOW],
      ]),
      ...overrides,
    });
  const lot = (...ids: string[]): LotFilament => ({ kind: 'filaments', filamentIds: ids });
  const takes = (effects: string[] | null, loaded: LotFilament, w = marked()) =>
    lotMatches(rule({ effects }), loaded, w, namedOf);

  it.each([
    [null, true, true],
    [[ORDINARY], true, false],
    [[MATTE], false, true],
    [[ORDINARY, MATTE], true, true],
  ])(
    'a rule for %j takes an ordinary filament: %s, a matte one: %s',
    (effects, ordinary, matte) => {
      expect(takes(effects, lot('1'))).toBe(ordinary);
      expect(takes(effects, lot('2'))).toBe(ordinary);
      expect(takes(effects, lot('3'))).toBe(matte);
    },
  );

  it('a lot of several filaments needs the effect on every one', () => {
    expect(takes([MATTE], lot('1', '3'))).toBe(false);
    expect(takes([MATTE, ORDINARY], lot('1', '3'))).toBe(true);
  });

  it('a lot whose filament nobody knows fits only any effect', () => {
    for (const loaded of [
      { kind: 'named', namedColourId: BLACK },
      { kind: 'unknown' },
    ] satisfies LotFilament[]) {
      expect(takes([MATTE], loaded)).toBe(false);
      expect(takes([ORDINARY], loaded)).toBe(false);
      expect(takes(null, loaded)).toBe(true);
    }
  });

  it('judges the effect without the filament list, since marks are the farm’s own', () => {
    const offline = marked({ filaments: null });
    expect(takes([MATTE], lot('1'), offline)).toBe(false);
    expect(takes([MATTE], lot('3'), offline)).toBe(true);
  });

  it('counts next to the colour', () => {
    const matteBlack = rule({ mode: 'named', values: [BLACK], effects: [MATTE] });
    expect(lotMatches(matteBlack, lot('1'), marked(), namedOf)).toBe(false);
    expect(
      lotMatches(matteBlack, lot('1'), marked({ effects: new Map([['1', MATTE]]) }), namedOf),
    ).toBe(true);
  });

  it('exact filaments have no effect', () => {
    const exact = rule({ mode: 'filament', values: ['1'], effects: [MATTE] });
    expect(lotMatches(exact, lot('1'), marked(), namedOf)).toBe(true);
    expect(resolveRule(exact, marked())).toEqual([['1']]);
  });

  it('a resolved rule leaves out filaments of other effects', () => {
    const near = rule({ mode: 'hex', values: ['#000000'], materials: ['PLA', 'PLA Matte'] });
    const far = marked({ deltaE: 12 });
    expect(resolveRule({ ...near, effects: [ORDINARY] }, far)).toEqual([['1', '2']]);
    expect(resolveRule({ ...near, effects: [MATTE] }, far)).toEqual([['3']]);
    expect(
      resolveRule(rule({ mode: 'named', values: [PINK, BLACK], effects: [GLOW] }), marked()),
    ).toEqual([['5'], []]);
  });

  it('any colour with effects resolves to one group of the filaments that fit', () => {
    expect(resolveRule(rule({ materials: ['PLA'], effects: [GLOW, ORDINARY] }), marked())).toEqual([
      ['1', '2', '5', '6'],
    ]);
    expect(resolveRule(rule({ materials: ['PLA'] }), marked())).toBeNull();
  });
});
