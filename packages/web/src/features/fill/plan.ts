import {
  type ConfirmedObject,
  fillParts,
  objectNameKey,
  PART_NAME_MAX,
  projectObjectName,
} from '@plastic-barrel/core';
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

/** An object's name without the extension of the file it came from. */
export function partName(object: string): string {
  return object.replace(/\.(stl|step|stp|obj|amf|3mf)$/i, '').trim() || object;
}

/** A part of the source plate under the name its beds get. */
export interface NamedPart {
  name: string;
  /** The part of the farm it is; null for "not a part", undefined when the farm does not know. */
  partId?: string | null | undefined;
}

/** The parts as the farm calls them, or as their objects are called in the project. */
export function namedParts(
  parts: ReadonlyArray<{ name: string; copies: number }>,
  farm: ReadonlyArray<{ id: string; name: string }>,
  version: { objects: readonly ConfirmedObject[]; yields: Readonly<Record<string, number>> },
): NamedPart[] {
  const known = fillParts(
    parts.map(({ name }) => ({ name, count: 1 })),
    { copies: parts, ...version },
  );
  return known.map(({ name, partId }) => {
    const own = farm.find(({ id }) => id === partId)?.name ?? partName(name);
    return { name: projectObjectName(own) || own, partId };
  });
}

/**
 * What the projects call the parts: as the person `typed`, else by their own names. G-code keeps only
 * letters and digits for sure, so a name that another part has already but for the rest gets a number,
 * and none of a part of the farm that it is not.
 */
export function projectNames(
  parts: readonly NamedPart[],
  typed: ReadonlyArray<string | null>,
  farm: ReadonlyArray<{ name: string }> = [],
): string[] {
  const wanted = parts.map(({ name }, part) => typed[part] ?? name);
  const others = new Set([...wanted, ...farm.map(({ name }) => name)].map(objectNameKey));
  const taken = new Set<string>();
  return wanted.map((name) => {
    let own = name;
    for (let number = 2; taken.has(objectNameKey(own)); number += 1) {
      const next = `${name.slice(0, PART_NAME_MAX - 5).trim()} ${number}`;
      if (!others.has(objectNameKey(next))) own = next;
    }
    taken.add(objectNameKey(own));
    return own;
  });
}

/** The longest name made of several. */
const NAME_LENGTH = 60;

/** Several names as one; what makes it too long is left out. */
export function joined(names: readonly string[]): string {
  let all = '';
  for (const name of names) {
    const next = all === '' ? name : `${all} + ${name}`;
    if (all !== '' && next.length > NAME_LENGTH) return `${all} + …`;
    all = next;
  }
  return all;
}

/** A product with the parts it takes. */
export interface NameProduct {
  name: string;
  lines: ReadonlyArray<{ partId: string; quantity: number }>;
}

/**
 * The projects a printer gets: one of all parts together, or one for every part. A part with 0 in
 * `perSet` is left out; each on its own, any other number is as good as 1. They are named after what is on their beds, never after the source plate, whose name may hold its own printer
 * and count: the product of a set that makes one, or the parts.
 */
export function groupsOf(
  /** Under the names of `projectNames`. */
  parts: readonly NamedPart[],
  how: How,
  perSet: readonly number[],
  products: readonly NameProduct[] = [],
): Group[] {
  const names = parts.map(({ name }) => name);
  if (parts.length > 1 && how === 'each') {
    return names
      .map((name, part) => ({ id: `part-${part}`, name, items: [{ part, count: 1 }] }))
      .filter((_, part) => (perSet[part] ?? 0) > 0);
  }
  const items = (parts.length === 1 ? [1] : perSet)
    .map((count, part) => ({ part, count }))
    .filter(({ count }) => count > 0);
  if (items.length === 0) return [];
  const held = new Map<string | null | undefined, number>();
  for (const { part, count } of items) {
    const id = parts[part]?.partId;
    held.set(id, (held.get(id) ?? 0) + count);
  }
  const product =
    parts.length === 1
      ? undefined
      : products.find(
          ({ lines }) =>
            lines.length === held.size &&
            lines.every(({ partId, quantity }) => held.get(partId) === quantity),
        );
  const labels = items.map(({ part, count }) =>
    count === 1 ? (names[part] as string) : `${count} ${names[part]}`,
  );
  return [{ id: 'all', name: (product?.name ?? joined(labels)).slice(0, PART_NAME_MAX), items }];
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
