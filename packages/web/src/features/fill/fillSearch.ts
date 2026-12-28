/** What the page that fills beds was opened with: the part a person came for. */
export interface FillSearch {
  part?: string;
}

export function fillSearch(search: Record<string, unknown>): FillSearch {
  return typeof search.part === 'string' && search.part !== '' ? { part: search.part } : {};
}
