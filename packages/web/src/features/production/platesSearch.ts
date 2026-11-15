/** What the plates screen was opened with: a waiting upload to link and the printer profile's folder. */
export interface PlatesSearch {
  link?: string;
  profile?: string;
}

export function platesSearch(search: Record<string, unknown>): PlatesSearch {
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
  const link = text(search.link);
  const profile = text(search.profile);
  return {
    ...(link === undefined ? {} : { link }),
    ...(profile === undefined ? {} : { profile }),
  };
}
