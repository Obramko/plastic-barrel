import { type PrinterListSearch, walkSearch } from '../farm/farmOrder.ts';

/** The parts of the printer page; the main view has no `tab` in its address. */
export type PrinterTab =
  | 'overview'
  | 'print'
  | 'queues'
  | 'control'
  | 'console'
  | 'history'
  | 'files'
  | 'system';

export interface PrinterSearch extends PrinterListSearch {
  tab?: Exclude<PrinterTab, 'overview'>;
  /** The print the History tab opens at. */
  run?: string;
}

/**
 * Keeps `tab` only when it names a tab other than the main view, so a link can open it, the print
 * the History tab opens at, and the context of the page the printer was opened from.
 */
export function printerSearch(search: Record<string, unknown>): PrinterSearch {
  return {
    ...walkSearch(search),
    ...(search.tab === 'print' ||
    search.tab === 'queues' ||
    search.tab === 'control' ||
    search.tab === 'console' ||
    search.tab === 'history' ||
    search.tab === 'files' ||
    search.tab === 'system'
      ? { tab: search.tab }
      : {}),
    ...(typeof search.run === 'string' && search.tab === 'history' ? { run: search.run } : {}),
  };
}
