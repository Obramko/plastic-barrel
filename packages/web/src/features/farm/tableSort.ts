import type { SortDirection, TableSort, TableSortColumn } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { jobProgress } from './attention.ts';
import { LEGEND_KEYS, legendKey } from './status.ts';

export function parseSort(sort: TableSort): { column: TableSortColumn; direction: SortDirection } {
  const [column, direction] = sort.split(':') as [TableSortColumn, SortDirection];
  return { column, direction };
}

/** The value a column sorts by; null sorts last in either direction. */
function sortValue(
  printer: PrinterView,
  column: TableSortColumn,
  placeOrder: ReadonlyMap<string, number>,
  now: Date,
): string | number | null {
  switch (column) {
    case 'name':
      return printer.name;
    case 'place': {
      const { place } = printer;
      if (place === null) return null;
      // The farm's order of places, then the cells row by row.
      return (placeOrder.get(place.id) ?? placeOrder.size) * 1e6 + place.row * 1e3 + place.column;
    }
    case 'state':
      return LEGEND_KEYS.indexOf(legendKey(printer, now));
    case 'progress':
      return jobProgress(printer);
    case 'ends':
      return printer.endsAt === null ? null : Date.parse(printer.endsAt);
    case 'file':
      return printer.snapshot.job.filename;
  }
}

/**
 * The printers of the one table in the chosen order. Printers without a value for the column (no
 * place, no print) come last either way; ties go by name.
 */
export function sortPrinters(
  printers: readonly PrinterView[],
  sort: TableSort,
  placeOrder: ReadonlyMap<string, number>,
  now: Date,
): PrinterView[] {
  const { column, direction } = parseSort(sort);
  const sign = direction === 'asc' ? 1 : -1;
  const byName = (a: PrinterView, b: PrinterView) => a.name.localeCompare(b.name);
  return [...printers].sort((a, b) => {
    const x = sortValue(a, column, placeOrder, now);
    const y = sortValue(b, column, placeOrder, now);
    if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
    const order =
      typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y);
    return order === 0 ? byName(a, b) : sign * order;
  });
}
