import {
  currentVersion,
  type KnownObjects,
  knownObjects,
  type PlateCandidate,
  proposeObjectMap,
  type UploadProposal,
} from '@plastic-barrel/core';
import type {
  FillBedRepository,
  PartRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PlateWithVersions,
  StoredPart,
} from '@plastic-barrel/db';

export interface PlateMatchingDeps {
  plates: Pick<PlateRepository, 'list'>;
  parts: Pick<PartRepository, 'list'>;
  plateFiles: Pick<PlateFileRepository, 'objectsOf'>;
  uploads: Pick<PlateUploadRepository, 'lastFileNames'>;
  fillBeds: Pick<FillBedRepository, 'aliases'>;
}

/** What the farm goes by when it proposes a file's plate and parts (M2b spec 2.3, 2.4). */
export interface PlateMatching {
  /** Every plate, archived ones too. */
  plates: PlateWithVersions[];
  /** The active parts. */
  parts: Array<{ id: string; name: string }>;
  /** The names an object can be a part by, `namedParts` of the active parts. */
  names: Array<{ id: string; name: string }>;
  known: KnownObjects;
  /** The version of a plate a file is compared with: the current one, else the newest. */
  compared(plate: PlateWithVersions): PlateWithVersions['versions'][number] | null;
  candidate(plate: PlateWithVersions): PlateCandidate;
  /** The active plates of a printer profile, which a file for it can be a version of. */
  candidates(profileId: string): PlateCandidate[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The parts by their names and then by the names of the parts merged into them (merging parts spec
 * 2), so an object of a file sliced before a merge is known. A name another part has now is that
 * part's, and one that went into two parts tells nothing.
 */
export function namedParts(
  parts: ReadonlyArray<Pick<StoredPart, 'id' | 'name' | 'mergedNames'>>,
): Array<{ id: string; name: string }> {
  const old = parts.flatMap(({ id, mergedNames }) => mergedNames.map((name) => ({ id, name })));
  const own = parts.map(({ id, name }) => ({ id, name }));
  return [
    ...own,
    ...old.filter(
      ({ id, name }) =>
        !own.some((part) => same(part.name, name)) &&
        old.every((other) => other.id === id || !same(other.name, name)),
    ),
  ];
}

const compared = (plate: PlateWithVersions) =>
  currentVersion(plate, plate.versions) ?? plate.versions.at(-1) ?? null;

export async function readPlateMatching(deps: PlateMatchingDeps): Promise<PlateMatching> {
  const [plates, parts, lastFiles, aliases] = await Promise.all([
    deps.plates.list(),
    deps.parts.list({ archived: false }),
    deps.uploads.lastFileNames(),
    deps.fillBeds.aliases(),
  ]);
  const objects = await deps.plateFiles.objectsOf(
    plates.flatMap((plate) => compared(plate)?.id ?? []),
  );
  const candidate = (plate: PlateWithVersions): PlateCandidate => {
    const version = compared(plate);
    return {
      id: plate.id,
      name: plate.name,
      lastFile: lastFiles.get(plate.id) ?? null,
      objects: version === null ? [] : (objects.get(version.id) ?? []),
      yields: version?.yields ?? {},
    };
  };
  return {
    plates,
    parts,
    names: namedParts(parts),
    known: knownObjects(objects.values(), parts, aliases),
    compared,
    candidate,
    candidates: (profileId) =>
      plates
        .filter((plate) => !plate.archived && plate.printerProfileId === profileId)
        .map(candidate),
  };
}

/**
 * A waiting file's object map with the objects it took for new parts looked up again: a person who
 * links several files one after another has made their parts since the files came in.
 */
export function knownSince(
  objectMap: UploadProposal['objectMap'],
  { names, known }: Pick<PlateMatching, 'names' | 'known'>,
): UploadProposal['objectMap'] {
  const now = proposeObjectMap(
    objectMap.map((entry) => entry.object),
    names,
    null,
    known,
    // The name a bed gave the part may end in a number that the object's name alone does not keep.
    new Map(
      objectMap.flatMap(({ object, newPartName }) =>
        newPartName === null ? [] : [[object, { newPartName }]],
      ),
    ),
  );
  return objectMap.map((entry, i) => (entry.newPartName === null ? entry : (now[i] ?? entry)));
}
