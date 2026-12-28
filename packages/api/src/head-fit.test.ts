import { runoutPeriod } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  confirmsFilament,
  type HeadContext,
  headFit,
  headRunouts,
  meetsRules,
  misfitTools,
  rememberedMisfits,
  rulesOfHead,
} from './head-fit.ts';

const spool = (filamentId: string, remainingG: number | null = 800) =>
  ({ id: filamentId, filamentId, material: 'PLA', remainingG, initialG: 1000 }) as never;
const white = spool('f-white');
const orange = spool('f-orange');
const head = (tool: number, change: object = {}) => ({
  tool,
  spool: null,
  untracked: null,
  empty: false,
  ...change,
});
const tiger = (t0: object, t1: object) => ({
  spool: white,
  tools: [head(0, t0), head(1, t1)],
});
const slot = (number: number, grams: number, feed: 'tool' | 'pause' = 'tool') => ({
  slot: number,
  grams,
  feed,
  filamentProfileId: 'tabby-pla',
  compatibleFilamentIds: ['f-white', 'f-red', 'f-orange'],
  material: 'PLA',
});

const named = new Map([
  ['f-white', 'white'],
  ['f-orange', 'orange'],
  ['f-red', 'red'],
]);
const context: HeadContext = {
  profiles: [
    { id: 'tabby-pla', name: 'Tabby PLA', material: 'PLA', filamentIds: ['f-white', 'f-red'] },
  ],
  namedOf: (id) => named.get(id) ?? null,
  materialOf: () => 'PLA',
  world: () => ({
    namedFilaments: new Map(),
    filaments: null,
    deltaE: 5,
    effects: new Map(),
  }),
};
const rule = (roleId: string, colour: string) => ({
  roleId,
  materials: null,
  mode: 'named' as const,
  values: [colour],
  effects: null,
});
/** Two-colour mice: a white body on slot 0, orange ears on slot 1. */
const mice = {
  slots: [slot(0, 30), slot(1, 12)],
  roles: [
    { partId: 'mouse', roleId: 'body', slot: 0 },
    { partId: 'mouse', roleId: 'ears', slot: 1 },
  ],
};
const wanted = {
  orderId: null,
  rules: { mouse: [rule('body', 'white'), rule('ears', 'orange')] },
} as never;
const list = (colour: string) => ({
  untracked: [{ filamentProfileId: 'tabby-pla', namedColourIds: [colour] }],
});

describe('the heads of a plate and a row’s colours (untracked filament per head 10.2)', () => {
  it('each tracked head answers for the roles its slot prints', () => {
    expect(misfitTools(tiger({ spool: white }, { spool: orange }), mice, wanted, context)).toEqual(
      [],
    );
    expect(misfitTools(tiger({ spool: white }, { spool: white }), mice, wanted, context)).toEqual([
      1,
    ]);
    expect(misfitTools(tiger({ spool: orange }, { spool: white }), mice, wanted, context)).toEqual([
      0, 1,
    ]);
  });

  it('a head without tracking takes its roles when one filament of its list does', () => {
    const right = tiger(list('white'), { spool: orange });
    expect(misfitTools(right, mice, wanted, context)).toEqual([]);
    const wrong = tiger(list('red'), { spool: orange });
    expect(misfitTools(wrong, mice, wanted, context)).toEqual([0]);
  });

  it('an empty head takes nothing, one with unknown filament takes any row', () => {
    const empty = tiger({ empty: true }, { spool: orange });
    expect(misfitTools(empty, mice, wanted, context)).toEqual([0]);
    expect(misfitTools(empty, mice, { orderId: null, rules: {} }, context)).toEqual([0]);
    expect(misfitTools(tiger({}, { spool: orange }), mice, wanted, context)).toEqual([]);
  });

  it('a rule for a role the plate does not print says nothing', () => {
    const more = {
      orderId: null,
      rules: {
        mouse: [rule('body', 'white'), rule('ears', 'orange'), rule('tail', 'red')],
        wand: [rule('handle', 'red')],
      },
    } as never;
    const fits = tiger({ spool: white }, { spool: orange });
    expect(misfitTools(fits, mice, more, context)).toEqual([]);
  });

  it('a plate one head prints asks that head alone, about every rule of the row', () => {
    const ears = {
      slots: [slot(0, 0), slot(1, 12)],
      roles: [{ partId: 'mouse', roleId: 'ears', slot: 1 }],
    };
    const row = { orderId: null, rules: { mouse: [rule('ears', 'orange')] } } as never;
    expect(misfitTools(tiger({ empty: true }, { spool: orange }), ears, row, context)).toEqual([]);
    expect(misfitTools(tiger({ spool: orange }, { spool: white }), ears, row, context)).toEqual([
      1,
    ]);
    expect(misfitTools(tiger({}, { spool: orange }), ears, wanted, context)).toEqual([1]);
  });

  it('a change at a pause, and a printer with one head, go by one filament', () => {
    const pause = { ...mice, slots: [slot(0, 30, 'pause'), slot(1, 12, 'pause')] };
    const both = tiger({ spool: white }, { spool: orange });
    expect(misfitTools(both, pause, wanted, context)).toEqual([0]);
    expect(misfitTools({ spool: white }, mice, wanted, context)).toEqual([0]);
    const plain = { orderId: null, rules: { mouse: [rule('body', 'white')] } } as never;
    expect(misfitTools({ spool: white }, mice, plain, context)).toEqual([]);
  });

  it('keeps every rule for a head that prints the whole plate', () => {
    const rules = { mouse: [rule('body', 'white'), rule('ears', 'orange')] } as never;
    expect(rulesOfHead(rules, mice.roles, [1], false)).toEqual({ mouse: [rule('ears', 'orange')] });
    expect(rulesOfHead(rules, mice.roles, [1], true)).toBe(rules);
  });
});

describe('when the spools of a plate run out (untracked filament per head 10.5)', () => {
  const printAt = new Date('2026-12-22T10:00:00Z');
  const endsAt = new Date('2026-12-22T20:00:00Z');
  const of = (printer: Parameters<typeof headRunouts>[0], slots = mice.slots, grams = 42) =>
    headRunouts(printer, { slots, grams }, 1000, printAt, endsAt);
  const period = (plateG: number, remainingG: number) =>
    runoutPeriod({ printAt, endsAt, plateG, remainingG, wholeG: 1000 });

  it('each tracked head has a period of its own, the first to begin first', () => {
    const both = tiger({ spool: spool('f-white', 25) }, { spool: spool('f-orange', 2) });
    expect(of(both, [slot(0, 300), slot(1, 120)], 420)).toEqual([period(300, 25), period(120, 2)]);
    const late = tiger({ spool: spool('f-white', 200) }, { spool: spool('f-orange', 2) });
    expect(of(late, [slot(0, 300), slot(1, 120)], 420)).toEqual([period(120, 2), period(300, 200)]);
  });

  it('a head without tracking has none, and one that lasts has none', () => {
    const half = tiger({ spool: spool('f-white', 25) }, list('white'));
    expect(of(half)).toEqual([period(30, 25)]);
    expect(of(tiger({ spool: white }, { spool: orange }))).toEqual([]);
  });

  it('a plate takes its grams at the density of the printer, not of the slicer', () => {
    const slots = [{ ...slot(0, 236), slicerDensity: 1.27 }];
    const on = (density: number | null) =>
      headRunouts(
        { spool: spool('f-white', 230) },
        { slots, grams: 236 },
        1000,
        printAt,
        endsAt,
        (filamentId) => (filamentId === 'f-white' ? density : null),
      );
    // 233 g on Whiskers, 227 g on Tom, and the slicer's 236 g where nobody knows the density.
    expect(on(1.256)).toEqual([period((236 * 1.256) / 1.27, 230)]);
    expect(on(1.219)).toEqual([]);
    expect(on(null)).toEqual([period(236, 230)]);
  });

  it('a corrected 0 g runs out at the start, and Spoolman’s own 0 g, which is unknown, has none', () => {
    const [first] = of({ spool: spool('f-white', 0) }, [slot(0, 200)], 200);
    expect(first?.from).toEqual(printAt);
    expect(of({ spool: spool('f-white', null) }, [slot(0, 200)], 200)).toEqual([]);
  });

  it('one head goes by the grams of the plate, as before', () => {
    expect(of({ spool: spool('f-white', 25) }, [slot(0, 30)], 44)).toEqual([period(44, 25)]);
  });
});

describe('a head’s filament and the plate’s filament profile (rethink spec 6.5a)', () => {
  const farm: HeadContext = {
    ...context,
    profiles: [
      { id: 'tabby', name: 'Tabby PETG', material: 'PETG', filamentIds: ['black', 'orange'] },
      { id: 'whiskers', name: 'Whiskers PETG', material: 'PETG', filamentIds: ['white'] },
      { id: 'sharing', name: 'Mittens PETG', material: 'PETG', filamentIds: ['orange'] },
      { id: 'cat', name: 'Cat PLA', material: 'PLA', filamentIds: ['white-pla'] },
      { id: 'bare', name: 'Socks PETG', material: 'PETG', filamentIds: [] },
    ],
    namedOf: (id) => (id === 'white-pla' ? 'white' : id),
    materialOf: (id) => (id.endsWith('pla') ? 'PLA' : 'PETG'),
  };
  const tabby = {
    slot: 0,
    grams: 30,
    feed: 'tool' as const,
    filamentProfileId: 'tabby',
    compatibleFilamentIds: ['black', 'orange'] as string[] | null,
    material: 'PETG',
  };
  const bare = { ...tabby, filamentProfileId: 'bare', compatibleFilamentIds: null };
  const loaded = (filamentId: string | null, material: string) => ({
    spool: { id: '9', filamentId, material, remainingG: 800 } as never,
  });
  const listed = (...profileIds: string[]) => ({
    spool: null,
    untracked: profileIds.map((filamentProfileId) => ({ filamentProfileId, namedColourIds: [] })),
  });
  const fit = (holds: Parameters<typeof headFit>[0], slot = tabby, rules = {}) =>
    headFit(holds, rules, slot, null, farm);
  const plate = (...slots: Array<Omit<typeof tabby, 'feed'> & { feed: 'tool' | 'pause' }>) => ({
    slots,
    roles: [{ partId: 'mouse', roleId: 'body', slot: 0 }],
  });
  const any = { orderId: null, rules: {} };
  const whiteOnly = { mouse: [rule('body', 'white')] } as never;

  it('a spool: a linked filament fits, its material waits, another is passed over', () => {
    expect(fit(loaded('black', 'PETG'))).toBe('fits');
    expect(fit(loaded('white', 'PETG'))).toBe('confirm');
    expect(fit(loaded('white-pla', 'PLA'))).toBe('other_material');
    expect(headFit(loaded('white-pla', 'PLA'), {}, null, null, farm)).toBe('fits');
  });

  it('a list: the profile or a shared filament fits, its material waits, another is passed over', () => {
    expect(fit(listed('tabby'))).toBe('fits');
    expect(fit(listed('sharing'))).toBe('fits');
    expect(fit(listed('bare'), bare)).toBe('fits');
    expect(fit(listed('whiskers'))).toBe('confirm');
    expect(fit(listed('cat'))).toBe('other_material');
    expect(fit(listed('cat', 'whiskers', 'sharing'))).toBe('fits');
  });

  it('the colour rule and the material are asked of the same entry of a list', () => {
    expect(fit(listed('cat', 'tabby'), tabby, whiteOnly)).toBe('other_material');
    expect(fit(listed('cat', 'whiskers'), tabby, whiteOnly)).toBe('confirm');
    expect(fit(listed('tabby'), tabby, whiteOnly)).toBe('colour');
  });

  it('a spool the farm does not know and one typed in by hand are not compared', () => {
    expect(fit({ spool: null })).toBe('fits');
    expect(fit(loaded(null, 'PLA'))).toBe('fits');
  });

  it('another material is a misfit, although the colour rules take it', () => {
    const grey = loaded('white-pla', 'PLA');
    expect(misfitTools(grey, plate(tabby), any, farm)).toEqual([0]);
    expect(meetsRules(grey, plate(tabby), any, farm)).toBe(true);
    expect(
      meetsRules(loaded('black', 'PETG'), plate(tabby), { ...any, rules: whiteOnly }, farm),
    ).toBe(false);
    const heads = tiger({ ...loaded('black', 'PETG') }, { ...grey });
    const both = plate(tabby, { ...tabby, slot: 1 });
    expect(misfitTools(heads, both, any, farm)).toEqual([1]);
  });

  it('a filament changed at a pause is not compared', () => {
    const paused = plate({ ...tabby, feed: 'pause' }, { ...tabby, slot: 1, feed: 'pause' });
    expect(misfitTools(loaded('white-pla', 'PLA'), paused, any, farm)).toEqual([]);
    expect(confirmsFilament(loaded('white', 'PETG'), paused, any, farm)).toEqual([]);
  });

  it('says why a person is needed', () => {
    const why = (holds: Parameters<typeof headFit>[0], slot = tabby) =>
      confirmsFilament(holds, plate(slot), any, farm);
    expect(why(loaded('black', 'PETG'))).toEqual([]);
    expect(why(loaded('white', 'PETG'))).toEqual(['filament_not_linked']);
    expect(why(loaded('white', 'PETG'), bare)).toEqual(['filament_unmapped']);
    expect(why({ spool: null }, bare)).toEqual(['filament_unmapped']);
    expect(why(listed('whiskers'))).toEqual(['filament_not_linked']);
    expect(why(listed('bare'), bare)).toEqual([]);
    expect(why(listed('whiskers'), bare)).toEqual(['filament_unmapped']);
  });

  it('a slot the file uses no filament of asks for nothing', () => {
    const second = { ...tabby, slot: 1 };
    const heads = tiger({}, loaded('black', 'PETG'));
    expect(confirmsFilament(heads, plate({ ...bare, grams: 0 }, second), any, farm)).toEqual([]);
    expect(confirmsFilament(heads, plate(bare, second), any, farm)).toEqual(['filament_unmapped']);
  });
});

describe('the misfits a printer remembers within a snapshot', () => {
  /** Tiger with white on both heads, so orange ears do not suit T1, and how often it is judged. */
  function remembering() {
    let judged = 0;
    const counting: HeadContext = {
      ...context,
      world: (orderId) => {
        judged += 1;
        return context.world(orderId);
      },
    };
    const both = tiger({ spool: white }, { spool: white });
    const plates: Record<string, typeof mice> = {
      mice,
      ears: { slots: [slot(1, 12)], roles: mice.roles },
    };
    const useOf = (plateId: string) => plates[plateId] ?? mice;
    return { misfits: rememberedMisfits(both, useOf, counting), judged: () => judged };
  }

  it('judges a row and a plate once, also when a forecast copies the row', () => {
    const { misfits, judged } = remembering();
    expect(misfits(wanted, 'mice')).toEqual([1]);
    const once = judged();
    expect(misfits(wanted, 'mice')).toEqual([1]);
    expect(misfits({ ...(wanted as object), progress: {} } as never, 'mice')).toEqual([1]);
    expect(judged()).toBe(once);
  });

  it('keeps plates, orders and changed rules of a row apart', () => {
    const { misfits, judged } = remembering();
    const row = { id: 'row', orderId: null, rules: { mouse: [rule('ears', 'orange')] } };
    expect(misfits(row as never, 'mice')).toEqual([1]);
    const changed = { ...row, rules: { mouse: [rule('ears', 'white')] } };
    expect(misfits(changed as never, 'mice')).toEqual([]);
    const before = judged();
    misfits({ ...row, orderId: 'order-7' } as never, 'mice');
    expect(judged()).toBeGreaterThan(before);
    expect(misfits(row as never, 'ears')).toEqual([1]);
  });
});
