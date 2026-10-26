import { describe, expect, it } from 'vitest';
import { formatCell, formatPlace, freeCells, rowLabel, shortCell } from './position.ts';

describe('cells in a place', () => {
  it('names rows with letters and columns with numbers from 1', () => {
    expect(formatCell({ row: 0, column: 0 })).toBe('A1');
    expect(formatCell({ row: 2, column: 3 })).toBe('C4');
    expect(rowLabel(25)).toBe('Z');
    expect(rowLabel(26)).toBe('AA');
  });

  it('names the place with the cell', () => {
    expect(formatPlace({ name: 'Cat tower', row: 1, column: 2 })).toBe('Cat tower B3');
  });
});

describe('the short cell name', () => {
  it('leaves out what a single row or column makes obvious', () => {
    expect(shortCell({ rows: 3, columns: 4 }, { row: 1, column: 2 })).toBe('B3');
    expect(shortCell({ rows: 1, columns: 3 }, { row: 0, column: 1 })).toBe('2');
    expect(shortCell({ rows: 3, columns: 1 }, { row: 2, column: 0 })).toBe('C');
    expect(shortCell({ rows: 1, columns: 1 }, { row: 0, column: 0 })).toBe('');
  });
});

describe('free cells', () => {
  const table = { id: 'table', rows: 2, columns: 2 };
  const at = (id: string, row: number, column: number) => ({
    id,
    place: { id: 'table', row, column },
  });

  it('leaves out the cells other printers stand in, row by row', () => {
    expect(freeCells(table, [at('luna', 0, 1), { id: 'oreo', place: null }])).toEqual([
      { row: 0, column: 0 },
      { row: 1, column: 0 },
      { row: 1, column: 1 },
    ]);
  });

  it('counts the cell of the printer being moved as free', () => {
    expect(freeCells(table, [at('luna', 0, 1)], 'luna')).toHaveLength(4);
  });

  it('ignores printers in other places', () => {
    expect(
      freeCells(table, [{ id: 'luna', place: { id: 'rack', row: 0, column: 0 } }]),
    ).toHaveLength(4);
  });
});
