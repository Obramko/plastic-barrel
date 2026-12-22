import { runoutPeriod } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { type HeadContext, headRunouts, misfitTools, rulesOfHead } from './head-fit.ts';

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
});

const named = new Map([
  ['f-white', 'white'],
  ['f-orange', 'orange'],
  ['f-red', 'red'],
]);
const context: HeadContext = {
  profiles: [{ id: 'tabby-pla', name: 'Tabby PLA', filamentIds: ['f-white', 'f-red'] }],
  namedOf: (id) => named.get(id) ?? null,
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

  it('one head goes by the grams of the plate, as before', () => {
    expect(of({ spool: spool('f-white', 25) }, [slot(0, 30)], 44)).toEqual([period(44, 25)]);
  });
});
