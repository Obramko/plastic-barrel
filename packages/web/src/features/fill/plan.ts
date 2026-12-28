import type { Placement } from '@plastic-barrel/nest';
import type { Plate } from '../production/queries.ts';

/** The highest count a search for "as many as fit" aims at. */
export const MOST = 1000;

export interface GroupItem {
  /** Index into the parts of the source plate. */
  part: number;
  /** Copies of it in one set. */
  count: number;
}

/** What one project is filled with: one part, or a set of them. */
export interface Group {
  id: string;
  /** What its beds are named after. */
  name: string;
  items: GroupItem[];
}

export type How = 'sets' | 'each';

/** The plate's name without the count at its end: "Bracket ×4" is "Bracket". Both alphabets have an "x". */
export function baseName(plate: string): string {
  return plate.replace(/(?:[\s_-]+[xх]|\s*×)\s*\d+\s*$/iu, '').trim() || plate;
}

/** An object's name without the extension of the file it came from. */
export function partName(object: string): string {
  return object.replace(/\.(stl|step|stp|obj|amf|3mf)$/i, '').trim() || object;
}

export function bedName(name: string, count: number): string {
  return `${name} ×${count}`;
}

/** The words joined as a file's name, without what file systems and slicers refuse in one. */
export function fileName(words: readonly string[], extension: string): string {
  const name = words
    .join(' ')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused in names
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${name}.${extension}`;
}

/** The projects a printer gets: one of all parts together, or one for every part. */
export function groupsOf(
  base: string,
  parts: ReadonlyArray<{ name: string }>,
  how: How,
  perSet: readonly number[],
): Group[] {
  if (parts.length === 1) return [{ id: 'all', name: base, items: [{ part: 0, count: 1 }] }];
  if (how === 'sets') {
    const items = perSet.map((count, part) => ({ part, count })).filter(({ count }) => count > 0);
    return items.length === 0 ? [] : [{ id: 'all', name: base, items }];
  }
  const taken = new Map<string, number>();
  return parts.map(({ name }, part) => {
    const plain = `${base} ${partName(name)}`;
    const times = (taken.get(plain) ?? 0) + 1;
    taken.set(plain, times);
    return {
      id: `part-${part}`,
      name: times === 1 ? plain : `${plain} ${times}`,
      items: [{ part, count: 1 }],
    };
  });
}

/** Why a plate cannot be filled from; null when it can. */
export function fillRefusal(
  version: Plate['versions'][number] | undefined,
): 'no_project' | 'unreadable' | 'no_plate' | null {
  const project = version?.project;
  if (project == null) return 'no_project';
  if (!project.checked) return 'unreadable';
  return project.plate === null ? 'no_plate' : null;
}

export interface SettingsVersion {
  plate: Plate;
  version: Plate['versions'][number];
}

/** The versions whose project can give a profile its settings, newest first. */
export function settingsVersions(
  plates: readonly Plate[],
  profileId: string,
  sourceVersionId: string,
): SettingsVersion[] {
  return plates
    .filter((plate) => plate.printerProfileId === profileId)
    .flatMap((plate) => plate.versions.map((version) => ({ plate, version })))
    .filter(
      ({ plate, version }) =>
        version.project?.checked === true && (!plate.archived || version.id === sourceVersionId),
    )
    .sort((a, b) => b.version.createdAt.localeCompare(a.version.createdAt));
}

/** What the searches for one group on one printer have found so far. */
export interface Found {
  /** The placements of every count that has a bed. */
  beds: ReadonlyMap<number, readonly Placement[]>;
  /** The largest of them; 0 for none. */
  most: number;
  /** The highest count a finished search aimed at; a higher one was never tried. */
  aimed: number;
}

export const NOTHING: Found = { beds: new Map(), most: 0, aimed: 0 };

export interface Wanted {
  counts: readonly number[];
  /** Also as many as fit. */
  most: boolean;
}

/**
 * What is still to be searched for: `counts` without a bed that may have one, and how far to climb,
 * 0 for not at all. Null when nothing is.
 */
export function missing(found: Found, wanted: Wanted): { counts: number[]; upTo: number } | null {
  const counts = wanted.counts.filter(
    (count) => !found.beds.has(count) && (count < found.most || count > found.aimed),
  );
  const aim = wanted.most ? MOST : Math.max(0, ...counts.filter((count) => count > found.most));
  const upTo = aim > found.aimed ? aim : 0;
  return counts.length === 0 && upTo === 0 ? null : { counts, upTo };
}

/** The beds a project gets, by count: the wanted ones that fit and the largest when it is wanted. */
export function bedsOf(found: Found, wanted: Wanted): number[] {
  const counts = wanted.counts.filter((count) => found.beds.has(count));
  if (wanted.most && found.most > 0) counts.push(found.most);
  return [...new Set(counts)].sort((a, b) => a - b);
}

/** The wanted counts that were tried and did not fit. */
export function leftOut(found: Found, wanted: Wanted): number[] {
  return wanted.counts
    .filter((count) => count > found.most && count <= found.aimed)
    .sort((a, b) => a - b);
}
