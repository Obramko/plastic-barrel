import { objectNameKey, projectObjectKey, SLICER_TOWER } from './slicer-project.ts';
import { type ConfirmedObject, type GivenObject, isNumberedApart } from './upload-match.ts';

/** An object of one set on a filled bed, under its name in the slicer project. */
export interface FillObject {
  name: string;
  /** Its name in the project the parts come from, when a person or the farm gave it another. */
  source?: string;
  /** Copies of it in one set. */
  count: number;
  /** The part it prints, null for "not a part"; left out when the farm cannot tell. */
  partId?: string | null;
}

/** A bed of a project the farm laid out, before its G-code arrives (fill the plate design 6). */
export interface FillBed {
  /** The project's file name without its extension. */
  fileName: string;
  /** What the project's beds are named after. */
  name: string;
  /** How many sets are on the bed. */
  count: number;
  objects: readonly FillObject[];
}

const plain = (name: string) => name.replace(/\s*[/\\]+\s*/g, ' ').trim();

/**
 * The name of a bed in the slicer and of its plate on the farm: "Bracket ×5 – Cat Tower 0.4". A
 * slash is left out: OrcaSlicer names a job by what follows it, and the project's name is lost.
 */
export function fillBedName(name: string, count: number, printer: string): string {
  return `${plain(name)} ×${count} – ${plain(printer)}`;
}

/** The words joined as a file's name, without what file systems and slicers refuse in one. */
export function fillFileName(words: readonly string[]): string {
  return words
    .join(' ')
    .replace(/[<>:"/\\|?*\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MODEL_FILE = /\.(stl|3mf|obj|step|stp|amf)$/i;

/** The longest name of a part. */
export const PART_NAME_MAX = 100;

/**
 * A name as an object of a project can have it: in one line, no longer than the name of a part.
 * Empty when it has no letter or digit, since G-code keeps too little of such a name to know it by.
 */
export function projectObjectName(name: string): string {
  const line = name
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, PART_NAME_MAX)
    .trim();
  return /[\p{L}\p{N}]/u.test(line) ? line : '';
}

/** A project's or a bed's name for comparing: only its letters, digits and the "×" of a count. */
const nameKey = (name: string) =>
  name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}×]+/gu, '');

/**
 * How the bed may be called in its project. The printer's name is the rest of the file's, so that it
 * is the one of then; a project made before beds named their printer has none.
 */
function bedKeys({ name, count, fileName }: FillBed): string[] {
  const own = nameKey(name);
  const counted = `${own}×${count}`;
  return [counted, counted + nameKey(fileName).slice(own.length)];
}

/** How many of each object there are, by the key a project and a G-code share. */
function countsOf(objects: Iterable<{ name: string; count: number }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { name, count } of objects) {
    const key = projectObjectKey(name);
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  return counts;
}

const sameCounts = (a: Map<string, number>, b: Map<string, number>) =>
  a.size === b.size && [...a].every(([key, count]) => b.get(key) === count);

const isTower = (object: string) => SLICER_TOWER.test(projectObjectKey(object));

/** Whether two sets hold the same objects of a source in the same counts, whatever they are called now. */
export function sameSet(a: readonly FillObject[], b: readonly FillObject[]): boolean {
  const before = (set: readonly FillObject[]) =>
    countsOf(set.map(({ name, source, count }) => ({ name: source ?? name, count })));
  return sameCounts(before(a), before(b));
}

type PartId = string | null | undefined;

/**
 * Finds the parts an object's name stands for among named objects. A number at the end of a name
 * counts when both names have it for sure; else it may be a copy's and is left out.
 */
function partsByName(
  objects: ReadonlyArray<{ name: string; partId?: PartId }>,
  /** Whether the number at the end of an object's name is its own. */
  isExact: (name: string) => boolean,
): (name: string, isExact: boolean) => PartId[] {
  const exact = new Map<string, Set<PartId>>();
  const loose = new Map<string, Set<PartId>>();
  const learn = (into: typeof exact, key: string, partId: PartId) =>
    into.set(key, (into.get(key) ?? new Set()).add(partId));
  for (const { name, partId } of objects) {
    if (isExact(name)) learn(exact, objectNameKey(name), partId);
    learn(loose, projectObjectKey(name), partId);
  }
  return (name, own) => [
    ...((own ? exact.get(objectNameKey(name)) : undefined) ??
      loose.get(projectObjectKey(name)) ??
      []),
  ];
}

/**
 * The parts of a set's objects, as they were confirmed on the version they come from. An object
 * whose name was confirmed as different parts keeps none: a person has to say. A version whose file
 * named no objects tells the part only when it has one part and one object in the same count.
 */
export function fillParts(
  set: ReadonlyArray<{ name: string; count: number }>,
  source: {
    /** The objects of the version's plate in its slicer project. */
    copies: ReadonlyArray<{ name: string; copies: number }>;
    objects: readonly ConfirmedObject[];
    yields: Readonly<Record<string, number>>;
  },
): FillObject[] {
  const yields = Object.entries(source.yields);
  const [only] = source.copies;
  const alone =
    source.objects.length === 0 &&
    source.copies.length === 1 &&
    yields.length === 1 &&
    only?.copies === yields[0]?.[1];
  const partsOf = partsByName(
    alone ? [{ name: only?.name ?? '', partId: yields[0]?.[0] ?? null }] : source.objects,
    isNumberedApart,
  );
  return set.map(({ name, count }) => {
    const found = partsOf(name, true);
    return found.length === 1 ? { name, count, partId: found[0] ?? null } : { name, count };
  });
}

/**
 * The bed a slicer plate was sliced from, or null (fill the plate design 6). OrcaSlicer names the
 * job after the project's file and the bed, "Bracket Cat Tower 0.4_Bracket ×5 – …", so the job begins
 * with the file's name, also when the browser added "(1)" to it. The bed's name and its objects are
 * the same; a file that names no objects goes by the names alone.
 */
export function matchFillBed<B extends FillBed>(
  sent: { projectName: string; plateKey: string; objects: readonly string[] },
  beds: readonly B[],
): B | null {
  const job = nameKey(sent.projectName);
  const plate = nameKey(sent.plateKey);
  const objects = countsOf(
    sent.objects.filter((name) => !isTower(name)).map((name) => ({ name, count: 1 })),
  );
  const fitting = beds.filter(
    (bed) =>
      bedKeys(bed).includes(plate) &&
      job.startsWith(nameKey(bed.fileName)) &&
      (objects.size === 0 ||
        sameCounts(
          objects,
          countsOf(bed.objects.map(({ name, count }) => ({ name, count: count * bed.count }))),
        )),
  );
  const longest = Math.max(...fitting.map((bed) => bed.fileName.length));
  return fitting.find((bed) => bed.fileName.length === longest) ?? null;
}

/** The parts of a file's objects as the bed knows them; null when it does not know them all. */
export function fillBedObjects(
  objects: readonly string[],
  bed: Pick<FillBed, 'objects'>,
): ConfirmedObject[] | null {
  if (bed.objects.some(({ partId }) => partId === undefined)) return null;
  const partsOf = partsByName(bed.objects, () => true);
  const confirmed: ConfirmedObject[] = [];
  for (const name of objects) {
    const found = isTower(name) ? [null] : partsOf(name, isNumberedApart(name));
    const [partId] = found;
    if (found.length !== 1 || partId === undefined) return null;
    confirmed.push({ name, partId });
  }
  return confirmed;
}

/**
 * What the bed a file comes from says of its objects: the part, or for one the farm does not know the
 * name it was given in the project. For `proposeObjectMap`.
 */
export function bedNames(
  objects: readonly string[],
  bed: Pick<FillBed, 'objects'>,
): Map<string, GivenObject> {
  const partsOf = partsByName(bed.objects, () => true);
  const given = new Map<string, GivenObject>();
  for (const object of objects) {
    if (isTower(object)) continue;
    const found = partsOf(object, isNumberedApart(object));
    const [partId] = found;
    if (found.length !== 1) continue;
    if (partId !== undefined) given.set(object, { partId });
    const own = bed.objects.find(({ name }) => objectNameKey(name) === objectNameKey(object));
    const source = own?.source?.replace(MODEL_FILE, '');
    if (partId !== undefined || own === undefined || source === undefined) continue;
    if (objectNameKey(own.name) !== objectNameKey(source))
      given.set(object, { newPartName: own.name });
  }
  return given;
}
