import { describe, expect, it } from 'vitest';
import type { BomLine, Order } from './model.ts';
import { dateProgress, datesProblem, nearestDate, orderDates } from './order-dates.ts';
import { madeQuantity, orderNeeds } from './order-needs.ts';

const DEC_28 = new Date('2026-12-28T10:00:00Z');
const JAN_31 = new Date('2027-01-31T10:00:00Z');

type Counts = Record<string, number>;

/** 1000 cat wands of a handle and a feather clip, 100 of them by 28 December. */
function wands(change: Partial<Order> = {}): Order {
  return {
    id: 'wands',
    name: 'Cat wands',
    deadline: JAN_31,
    earlier: [{ deadline: DEC_28, quantity: 100 }],
    customerId: null,
    target: { kind: 'product', productId: 'wand', kits: 1000 },
    state: 'active',
    parts: [],
    made: {},
    createdAt: new Date('2026-12-20T10:00:00Z'),
    ...change,
  };
}

function bom(clip: BomLine['margin'] = null, clipsPerKit = 1): BomLine[] {
  return [
    { partId: 'handle', quantity: 1, margin: null },
    { partId: 'clip', quantity: clipsPerKit, margin: clip },
  ];
}

function progress(made: Counts, printing: Counts = {}, lines = bom(), change: Partial<Order> = {}) {
  const order = wands({ made, printing, ...change });
  return dateProgress(order, orderNeeds(order, lines));
}

describe('orderDates', () => {
  it('lists every date in time order, the last with what the earlier ones leave', () => {
    const order = wands({
      earlier: [
        { deadline: new Date('2027-01-10T10:00:00Z'), quantity: 300 },
        { deadline: DEC_28, quantity: 100 },
      ],
    });
    expect(orderDates(order)).toEqual([
      { deadline: DEC_28, quantity: 100 },
      { deadline: new Date('2027-01-10T10:00:00Z'), quantity: 300 },
      { deadline: JAN_31, quantity: 600 },
    ]);
  });

  it('puts an open rest last', () => {
    expect(orderDates(wands({ deadline: null }))).toEqual([
      { deadline: DEC_28, quantity: 100 },
      { deadline: null, quantity: 900 },
    ]);
  });
});

describe('dateProgress', () => {
  it('fills the nearest date first and says what each part lacks', () => {
    const dates = progress({ handle: 200, clip: 40 }, { clip: 24 });
    expect(dates.map((date) => date.made)).toEqual([40, 0]);
    expect(dates.map((date) => date.covered)).toEqual([false, false]);
    expect(dates[0]?.parts).toEqual({
      handle: { needed: 100, left: 0 },
      clip: { needed: 100, left: 36 },
    });
    expect(dates[1]?.parts).toEqual({
      handle: { needed: 1000, left: 800 },
      clip: { needed: 1000, left: 936 },
    });
  });

  it('spreads the spares over the dates by their quantities', () => {
    const percent = progress({}, {}, bom({ kind: 'percent', value: 10 }));
    expect(percent.map((date) => date.parts.clip?.needed)).toEqual([110, 1100]);
    const count = progress({}, {}, bom({ kind: 'count', value: 3 }));
    expect(count.map((date) => date.parts.clip?.needed)).toEqual([101, 1003]);
  });

  it('covers a date only with its spares, and counts no kit for the next before that', () => {
    const lines = bom({ kind: 'percent', value: 10 });
    const short = progress({ handle: 200, clip: 105 }, {}, lines);
    expect(short.map(({ made, covered }) => [made, covered])).toEqual([
      [100, false],
      [0, false],
    ]);
    const full = progress({ handle: 200, clip: 110 }, {}, lines);
    expect(full.map(({ made, covered }) => [made, covered])).toEqual([
      [100, true],
      [0, false],
    ]);
  });

  it('gives what is over a date to the next, and never more than the order asks', () => {
    expect(progress({ handle: 250, clip: 250 }).map((date) => date.made)).toEqual([100, 150]);
    const over = progress({ handle: 1200, clip: 1200 });
    expect(over.map((date) => date.made)).toEqual([100, 900]);
    expect(over[1]?.parts.clip).toEqual({ needed: 1000, left: 0 });
  });

  it('uncovers a date when a reject takes a part back', () => {
    expect(nearestDate(progress({ handle: 100, clip: 100 }))?.deadline).toEqual(JAN_31);
    expect(nearestDate(progress({ handle: 100, clip: 99 }))?.deadline).toEqual(DEC_28);
  });

  it('counts a part twice when a kit needs two', () => {
    const [first] = progress({ handle: 100, clip: 30 }, {}, bom(null, 2));
    expect(first?.made).toBe(15);
    expect(first?.parts.clip).toEqual({ needed: 200, left: 170 });
  });

  it('is what the order says of itself when it has one date', () => {
    const order = wands({ earlier: [], made: { handle: 200, clip: 40 }, printing: { clip: 24 } });
    const needs = orderNeeds(order, bom({ kind: 'percent', value: 7 }));
    const dates = dateProgress(order, needs);
    expect(dates).toHaveLength(1);
    expect(dates[0]?.made).toBe(madeQuantity({ ...order, needs }));
    expect(dates[0]?.parts.clip?.left).toBe(needs[1]?.left);
  });

  it('covers nothing of a product without parts', () => {
    expect(progress({}, {}, []).map(({ made, covered }) => [made, covered])).toEqual([
      [0, false],
      [0, false],
    ]);
  });

  it('counts an order of one part in parts', () => {
    const [first] = progress({ clip: 60 }, {}, [], {
      target: { kind: 'part', partId: 'clip', count: 1000 },
    });
    expect(first?.made).toBe(60);
  });
});

describe('nearestDate', () => {
  it('is none once every date is covered', () => {
    expect(nearestDate(progress({ handle: 1000, clip: 1000 }))).toBeNull();
  });
});

describe('datesProblem', () => {
  const of = (earlier: [Date, number][], deadline: Date | null = JAN_31, quantity = 1000) =>
    datesProblem({
      quantity,
      deadline,
      earlier: earlier.map(([date, count]) => ({ deadline: date, quantity: count })),
    });

  it('takes earlier dates that leave something for the last', () => {
    expect(of([])).toBeNull();
    expect(of([[DEC_28, 999]])).toBeNull();
    expect(of([[JAN_31, 100]], null)).toBeNull();
  });

  it('names the rule that is broken', () => {
    expect(of([[DEC_28, 1000]])).toBe('dates_over_total');
    expect(of([[DEC_28, 100]], JAN_31, 50)).toBe('dates_over_total');
    expect(
      of([
        [DEC_28, 100],
        [new Date(DEC_28), 200],
      ]),
    ).toBe('dates_repeat');
    expect(of([[JAN_31, 100]])).toBe('dates_after_deadline');
  });
});
