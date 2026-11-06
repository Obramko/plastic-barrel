import { type PrinterListSearch, walkSearch } from '../farm/farmOrder.ts';

export interface WalkScreenSearch extends PrinterListSearch {
  /** The printer on screen; the first of the list when missing or not in it. */
  printer?: string;
  /** The printer page the screen was opened from; Close goes back there, else to the dashboard. */
  back?: string;
}

function printerId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length >= 1 && value.length <= 64 ? value : undefined;
}

/** Keeps the context and the two printers of the walk-through's address, and nothing else. */
export function walkScreenSearch(search: Record<string, unknown>): WalkScreenSearch {
  const printer = printerId(search.printer);
  const back = printerId(search.back);
  return {
    ...walkSearch(search),
    ...(printer === undefined ? {} : { printer }),
    ...(back === undefined ? {} : { back }),
  };
}
