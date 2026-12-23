import { describe, expect, it } from 'vitest';
import { type DatesDraft, datesBody, datesState, draftOf, rowProblem } from './orderDates.ts';

const DEC_28 = '2026-12-28';
const JAN_31 = '2027-01-31';

/** What the form sends, with a day in place of its last minute. */
const body = (draft: DatesDraft) => datesBody(draft, (day) => day);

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
    expect(body(over)).toBeNull();
  });

  it('add up to the total when none was typed', () => {
    const sum = draft(null, [100, DEC_28], [950, JAN_31]);
    expect(datesState(sum)).toEqual({ kind: 'sum', total: 1050 });
    expect(body(sum)).toEqual({
      quantity: 1050,
      deadline: JAN_31,
      earlier: [{ deadline: DEC_28, quantity: 100 }],
    });
  });

  it('leave the rest without a deadline when some are missing', () => {
    expect(body(draft(1000, [100, DEC_28]))).toEqual({
      quantity: 1000,
      deadline: null,
      earlier: [{ deadline: DEC_28, quantity: 100 }],
    });
  });

  it('are sent in time order whatever order they were typed in', () => {
    expect(body(draft(1000, [900, JAN_31], [100, DEC_28]))).toEqual({
      quantity: 1000,
      deadline: JAN_31,
      earlier: [{ deadline: DEC_28, quantity: 100 }],
    });
  });

  it('are an order with one date when one row holds the whole total', () => {
    expect(body(draft(1000, [1000, JAN_31]))).toEqual({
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
    expect(body(rows)).toBeNull();
  });

  it('without rows are the total and the deadline', () => {
    expect(body({ total: 20, deadline: JAN_31, rows: [] })).toEqual({
      quantity: 20,
      deadline: JAN_31,
      earlier: [],
    });
    expect(body({ total: 20, deadline: '', rows: [] })?.deadline).toBeNull();
    expect(body({ total: null, deadline: JAN_31, rows: [] })).toBeNull();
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
  });

  it('is sent back with the moments it came with, except for a day a person changed', () => {
    const at10 = `${DEC_28}T10:00:00.000Z`;
    const opened = draftOf(
      { target, deadline: iso(JAN_31), earlier: [{ deadline: at10, quantity: 100 }] },
      dayOf,
    );
    expect(body(opened)).toEqual({
      quantity: 1000,
      deadline: iso(JAN_31),
      earlier: [{ deadline: at10, quantity: 100 }],
    });
    const moved = opened.rows.map((row, index) =>
      index === 1 ? { ...row, day: '2027-02-01' } : row,
    );
    expect(body({ ...opened, rows: moved })).toMatchObject({
      deadline: '2027-02-01',
      earlier: [{ deadline: at10 }],
    });
    const single = draftOf({ target, deadline: at10, earlier: [] }, dayOf);
    expect(body(single)?.deadline).toBe(at10);
    expect(body({ ...single, deadline: JAN_31 })?.deadline).toBe(JAN_31);
  });

  it('may hold two moments of one day, but no new row on a day that is there', () => {
    const [at10, at18] = [`${DEC_28}T10:00:00.000Z`, `${DEC_28}T18:00:00.000Z`];
    const opened = draftOf(
      { target, deadline: at18, earlier: [{ deadline: at10, quantity: 100 }] },
      dayOf,
    );
    expect(opened.rows.map((row) => rowProblem(opened, row.key))).toEqual([null, null]);
    expect(body(opened)).toMatchObject({ deadline: at18, earlier: [{ deadline: at10 }] });
    const added = { ...opened, rows: [...opened.rows, { key: 'new', quantity: 5, day: DEC_28 }] };
    expect(rowProblem(added, 'new')).toBe('repeat');
  });

  it('shows an open rest as missing', () => {
    const opened = draftOf({ target, deadline: null, earlier }, dayOf);
    expect(datesState(opened)).toEqual({ kind: 'missing', count: 900 });
  });

  it('shows one date as the deadline field', () => {
    expect(draftOf({ target, deadline: iso(JAN_31), earlier: [] }, dayOf)).toMatchObject({
      total: 1000,
      deadline: JAN_31,
      rows: [],
    });
  });
});
