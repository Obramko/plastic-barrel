/**
 * What the plates screen was opened with: a waiting upload to link, the printer profile's folder and
 * a one-off file to print once.
 */
export interface PlatesSearch {
  link?: string;
  profile?: string;
  printOnce?: string;
}

export function platesSearch(search: Record<string, unknown>): PlatesSearch {
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
  const link = text(search.link);
  const profile = text(search.profile);
  const printOnce = text(search.printOnce);
  return {
    ...(link === undefined ? {} : { link }),
    ...(profile === undefined ? {} : { profile }),
    ...(printOnce === undefined ? {} : { printOnce }),
  };
}
