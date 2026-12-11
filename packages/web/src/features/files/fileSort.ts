/** The orders a printer's file list offers: the newest change first, by name, or the longest print first. */
export type FileSort = 'newest' | 'name' | 'time';

export const FILE_SORTS: readonly FileSort[] = ['newest', 'name', 'time'];

interface SortedFile {
  name: string;
  modifiedAt: string;
  estimatedTimeS: number | null;
}

/** A stored choice, or the newest first for none or one this version does not know. */
export function savedFileSort(value: string | null): FileSort {
  return FILE_SORTS.find((sort) => sort === value) ?? 'newest';
}

/**
 * The files in the chosen order, as a new list. Names compare as a person reads them: case aside and
 * "mouse 9" before "mouse 10". A file without a print time goes last; ties go by name.
 */
export function sortFiles<T extends SortedFile>(
  files: readonly T[],
  sort: FileSort,
  locale: string,
): T[] {
  const byName = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const name = (a: T, b: T) => byName.compare(a.name, b.name);
  return files.toSorted((a, b) => {
    if (sort === 'newest') {
      return Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || name(a, b);
    }
    if (sort === 'time') {
      const at = a.estimatedTimeS ?? -1;
      const bt = b.estimatedTimeS ?? -1;
      return bt - at || name(a, b);
    }
    return name(a, b);
  });
}
