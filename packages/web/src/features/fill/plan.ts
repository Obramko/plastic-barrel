import { type ConfirmedObject, fillParts } from '@plastic-barrel/core';
import { shownVersion } from '../production/currentVersion.ts';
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

/**
 * The projects a printer gets: one of all parts together, or one for every part. One of several
 * parts alone is named after it either way: "Cat wand Feather clip".
 */
export function groupsOf(
  base: string,
  parts: ReadonlyArray<{ name: string }>,
  how: How,
  perSet: readonly number[],
): Group[] {
  if (parts.length === 1) return [{ id: 'all', name: base, items: [{ part: 0, count: 1 }] }];
  const taken = new Map<string, number>();
  const names = parts.map(({ name }) => {
    const plain = `${base} ${partName(name)}`;
    const times = (taken.get(plain) ?? 0) + 1;
    taken.set(plain, times);
    return times === 1 ? plain : `${plain} ${times}`;
  });
  if (how === 'sets') {
    const items = perSet.map((count, part) => ({ part, count })).filter(({ count }) => count > 0);
    const [first] = items;
    if (first === undefined) return [];
    return [{ id: 'all', name: items.length === 1 ? (names[first.part] ?? base) : base, items }];
  }
  return names.map((name, part) => ({ id: `part-${part}`, name, items: [{ part, count: 1 }] }));
}

/**
 * One of the wanted part and none of the others, as counts per set; null when the farm does not
 * know which object of the project the part is.
 */
export function partSet(
  parts: ReadonlyArray<{ name: string; copies: number }>,
  partId: string,
  version: { objects: readonly ConfirmedObject[]; yields: Readonly<Record<string, number>> },
): number[] | null {
  const known = fillParts(
    parts.map(({ name }) => ({ name, count: 1 })),
    { copies: parts, ...version },
  );
  const perSet = known.map((object) => (object.partId === partId ? 1 : 0));
  return perSet.some((count) => count > 0) ? perSet : null;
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

/**
 * The plates a part's beds can be filled from, by their shown versions: those with only this part
 * first, then the newest. Without one, why.
 */
export function platesToFill(
  plates: readonly Plate[],
  partId: string,
): { plates: SettingsVersion[]; refusal: 'no_plate' | 'no_project' | 'unusable' | null } {
  const giving = plates.flatMap((plate): SettingsVersion[] => {
    const version = shownVersion(plate);
    const gives = version !== undefined && (version.yields[partId] ?? 0) > 0;
    return gives && !plate.archived && !plate.service ? [{ plate, version }] : [];
  });
  const usable = giving.filter(({ version }) => fillRefusal(version) === null);
  if (usable.length === 0) {
    const bare = giving.every(({ version }) => fillRefusal(version) === 'no_project');
    return {
      plates: [],
      refusal: giving.length === 0 ? 'no_plate' : bare ? 'no_project' : 'unusable',
    };
  }
  const others = ({ version }: SettingsVersion) => (Object.keys(version.yields).length > 1 ? 1 : 0);
  usable.sort(
    (a, b) => others(a) - others(b) || b.version.createdAt.localeCompare(a.version.createdAt),
  );
  return { plates: usable, refusal: null };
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

/**
 * The profiles by their models: the source's first, then those with a project to take settings
 * from, then the others, by name. Within a model the same.
 */
export function profilesByModel<Profile extends { id: string; modelId: string; name: string }>(
  profiles: readonly Profile[],
  models: ReadonlyArray<{ id: string; name: string }>,
  sourceId: string,
  isReady: (profileId: string) => boolean,
): Profile[][] {
  const rank = ({ id }: Profile) => (id === sourceId ? 0 : isReady(id) ? 1 : 2);
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const nameOf = ({ modelId }: Profile) => models.find(({ id }) => id === modelId)?.name ?? '';
  const groups = new Map<string, Profile[]>();
  for (const profile of [...profiles].sort(
    (a, b) => rank(a) - rank(b) || byName(nameOf(a), nameOf(b)) || byName(a.name, b.name),
  )) {
    const group = groups.get(profile.modelId);
    if (group === undefined) groups.set(profile.modelId, [profile]);
    else group.push(profile);
  }
  return [...groups.values()];
}
