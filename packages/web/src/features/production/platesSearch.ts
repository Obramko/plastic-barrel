/** What the plates screen was opened with: a waiting upload to link (`?link=`). */
export interface PlatesSearch {
  link?: string;
}

export function platesSearch(search: Record<string, unknown>): PlatesSearch {
  return typeof search.link === 'string' && search.link !== '' ? { link: search.link } : {};
}
