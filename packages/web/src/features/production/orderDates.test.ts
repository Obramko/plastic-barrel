import { describe, expect, it } from 'vitest';
import { type DatesDraft, datesBody, datesState, draftOf, rowProblem } from './orderDates.ts';

const DEC_28 = '2026-12-28';
const JAN_31 = '2027-01-31';

/** Rows as [quantity, day], keyed 1, 2, ... */
function draft(total: number | null, ...rows: [number | null, string][]): DatesDraft {
  return {
    total,
    deadline: '',
    rows: rows.map(([quantity, day], index) => ({ key: `${index + 1}`, quantity, day })),
  };
}

describe('the dates of the order form', () => {
  it('say how many of the total have no date yet', () => {
    expect(datesState(draft(1000, [100, DEC_28]))).toEqual({ kind: 'missing', count: 900 });
    expect(datesState(draft(1000, [100, DEC_28], [null, '']))).toEqual({
      kind: 'missing',
      count: 900,
    });
    expect(datesState(draft(1000, [100, DEC_28], [900, JAN_31]))).toEqual({ kind: 'fits' });
  });

  it('say how many are over the total', () => {
    const over = draft(1000, [100, DEC_28], [950, JAN_31]);
    expect(datesState(over)).toEqual({ kind: 'over', count: 50 });
    expect(datesBody(over)).toBeNull();
  });

  it('add up to the total when none was typed', () => {
    const sum = draft(null, [100, DEC_28], [950, JAN_31]);
    expect(datesState(sum)).toEqual({ kind: 'sum', total: 1050 });
    expect(datesBody(sum)).toEqual({
      quantity: 1050,
      deadline: JAN_31,
      earlier: [{ day: DEC_28, quantity: 100 }],
    });
  });

  it('leave the rest without a deadline when some are missing', () => {
    expect(datesBody(draft(1000, [100, DEC_28]))).toEqual({
      quantity: 1000,
      deadline: null,
      earlier: [{ day: DEC_28, quantity: 100 }],
    });
  });

  it('are sent in time order whatever order they were typed in', () => {
    expect(datesBody(draft(1000, [900, JAN_31], [100, DEC_28]))).toEqual({
      quantity: 1000,
      deadline: JAN_31,
      earlier: [{ day: DEC_28, quantity: 100 }],
    });
  });

  it('are an order with one date when one row holds the whole total', () => {
    expect(datesBody(draft(1000, [1000, JAN_31]))).toEqual({
      quantity: 1000,
      deadline: JAN_31,
      earlier: [],
    });
  });

  it('name what a row lacks', () => {
    const rows = draft(1000, [null, DEC_28], [100, ''], [5, JAN_31], [6, JAN_31]);
    expect(['1', '2', '3', '4'].map((key) => rowProblem(rows, key))).toEqual([
      'quantity',
      'date',
      null,
      'repeat',
    ]);
    expect(datesBody(rows)).toBeNull();
  });

  it('without rows are the total and the deadline', () => {
    expect(datesBody({ total: 20, deadline: JAN_31, rows: [] })).toEqual({
      quantity: 20,
      deadline: JAN_31,
      earlier: [],
    });
    expect(datesBody({ total: 20, deadline: '', rows: [] })?.deadline).toBeNull();
    expect(datesBody({ total: null, deadline: JAN_31, rows: [] })).toBeNull();
  });
});

describe('an order opened in the form', () => {
  const iso = (day: string) => `${day}T21:59:00.000Z`;
  const dayOf = (at: string) => at.slice(0, 10);
  const target = { kind: 'part' as const, partId: 'handle', count: 1000 };
  const earlier = [{ deadline: iso(DEC_28), quantity: 100 }];

  it('shows a row per date with its total typed', () => {
    const opened = draftOf({ target, deadline: iso(JAN_31), earlier }, dayOf);
    expect(opened.total).toBe(1000);
    expect(opened.rows.map(({ quantity, day }) => [quantity, day])).toEqual([
      [100, DEC_28],
      [900, JAN_31],
    ]);
    expect(datesBody(opened)).toEqual({
      quantity: 1000,
      deadline: JAN_31,
      earlier: [{ day: DEC_28, quantity: 100 }],
    });
  });

  it('shows an open rest as missing', () => {
    const opened = draftOf({ target, deadline: null, earlier }, dayOf);
    expect(datesState(opened)).toEqual({ kind: 'missing', count: 900 });
  });

  it('shows one date as the deadline field', () => {
    expect(draftOf({ target, deadline: iso(JAN_31), earlier: [] }, dayOf)).toEqual({
      total: 1000,
      deadline: JAN_31,
      rows: [],
    });
  });
});
