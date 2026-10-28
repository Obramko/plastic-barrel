/** The parts of the printer page; the main view has no `tab` in its address. */
export type PrinterTab = 'overview' | 'system';

export interface PrinterSearch {
  tab?: 'system';
}

/** Keeps `tab` only when it names a tab other than the main view, so a link can open it. */
export function printerSearch(search: Record<string, unknown>): PrinterSearch {
  return search.tab === 'system' ? { tab: 'system' } : {};
}
