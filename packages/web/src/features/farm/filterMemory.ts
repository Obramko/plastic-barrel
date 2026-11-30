import { type PrinterListSearch, walkSearch } from './farmFilters.ts';

/** Where this browser keeps the farm page's last filters (farm filters spec {4.2}). */
export const FILTER_MEMORY_KEY = 'pb.farm.filters';

/** The filters this browser used last; storage may be off or hold rubbish, so a failure means none. */
export function storedFilters(): PrinterListSearch {
  try {
    const value = localStorage.getItem(FILTER_MEMORY_KEY);
    const parsed: unknown = value === null ? null : JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null
      ? walkSearch(parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function storeFilters(search: PrinterListSearch): void {
  try {
    localStorage.setItem(FILTER_MEMORY_KEY, JSON.stringify(walkSearch({ ...search })));
  } catch {
    // The filters then last until the page closes.
  }
}
