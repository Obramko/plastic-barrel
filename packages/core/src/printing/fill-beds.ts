import { projectObjectKey, SLICER_TOWER } from './slicer-project.ts';
import type { ConfirmedObject } from './upload-match.ts';

/** An object of one set on a filled bed, under its name in the slicer project. */
export interface FillObject {
  name: string;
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

/** Whether two sets hold the same objects in the same counts. */
export function sameSet(a: readonly FillObject[], b: readonly FillObject[]): boolean {
  return sameCounts(countsOf(a), countsOf(b));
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
  const parts = new Map<string, Set<string | null>>();
  for (const { name, partId } of source.objects) {
    const key = projectObjectKey(name);
    parts.set(key, (parts.get(key) ?? new Set()).add(partId));
  }
  const yields = Object.entries(source.yields);
  const [only] = source.copies;
  if (
    source.objects.length === 0 &&
    source.copies.length === 1 &&
    yields.length === 1 &&
    only?.copies === yields[0]?.[1]
  ) {
    parts.set(projectObjectKey(only?.name ?? ''), new Set([yields[0]?.[0] ?? null]));
  }
  return set.map(({ name, count }) => {
    const found = [...(parts.get(projectObjectKey(name)) ?? [])];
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
  const parts = new Map<string, Set<string | null>>();
  for (const { name, partId } of bed.objects) {
    if (partId === undefined) return null;
    const key = projectObjectKey(name);
    parts.set(key, (parts.get(key) ?? new Set()).add(partId));
  }
  const confirmed: ConfirmedObject[] = [];
  for (const name of objects) {
    const found = isTower(name) ? [null] : [...(parts.get(projectObjectKey(name)) ?? [])];
    const [partId] = found;
    if (found.length !== 1 || partId === undefined) return null;
    confirmed.push({ name, partId });
  }
  return confirmed;
}
