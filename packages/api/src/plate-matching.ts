import {
  currentVersion,
  type KnownObjects,
  knownObjects,
  type PlateCandidate,
  proposeObjectMap,
  type UploadProposal,
} from '@plastic-barrel/core';
import type {
  PartRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PlateWithVersions,
} from '@plastic-barrel/db';

export interface PlateMatchingDeps {
  plates: Pick<PlateRepository, 'list'>;
  parts: Pick<PartRepository, 'list'>;
  plateFiles: Pick<PlateFileRepository, 'objectsOf'>;
  uploads: Pick<PlateUploadRepository, 'lastFileNames'>;
}

/** What the farm goes by when it proposes a file's plate and parts (M2b spec 2.3, 2.4). */
export interface PlateMatching {
  /** Every plate, archived ones too. */
  plates: PlateWithVersions[];
  /** The active parts. */
  parts: Array<{ id: string; name: string }>;
  known: KnownObjects;
  /** The version of a plate a file is compared with: the current one, else the newest. */
  compared(plate: PlateWithVersions): PlateWithVersions['versions'][number] | null;
  candidate(plate: PlateWithVersions): PlateCandidate;
  /** The active plates of a printer profile, which a file for it can be a version of. */
  candidates(profileId: string): PlateCandidate[];
}

const compared = (plate: PlateWithVersions) =>
  currentVersion(plate, plate.versions) ?? plate.versions.at(-1) ?? null;

export async function readPlateMatching(deps: PlateMatchingDeps): Promise<PlateMatching> {
  const [plates, parts, lastFiles] = await Promise.all([
    deps.plates.list(),
    deps.parts.list({ archived: false }),
    deps.uploads.lastFileNames(),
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
    known: knownObjects(objects.values(), parts),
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
  { parts, known }: Pick<PlateMatching, 'parts' | 'known'>,
): UploadProposal['objectMap'] {
  const now = proposeObjectMap(
    objectMap.map((entry) => entry.object),
    parts,
    null,
    known,
  );
  return objectMap.map((entry, i) => (entry.newPartName === null ? entry : (now[i] ?? entry)));
}
