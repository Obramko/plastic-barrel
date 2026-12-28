import type { Plate } from '../production/queries.ts';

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
