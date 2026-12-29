import type { Readable } from 'node:stream';
import {
  type Clock,
  effectiveSettings,
  matchProjectPlate,
  objectSettingsOf,
  type ProjectReading,
  projectSettingsDifferences,
  readSlicerProject,
  type SettingDifference,
  type SlicerSettings,
  sameSet,
} from '@plastic-barrel/core';
import {
  type BedOfPlate,
  FileStorageError,
  type FileStore,
  type FillBedRepository,
  type PlateFileRepository,
  type PlateUpload,
  type PlateUploadRepository,
  type PlateVersionProjectRepository,
  type PlateVersionSettingsRepository,
  PROJECT_KIND,
  type ProjectInfo,
  type SettingsRepository,
  type StoredFile,
  type StoredProject,
  UploadNotFoundError,
  UploadStateError,
} from '@plastic-barrel/db';
import { isBare } from '@plastic-barrel/fill';
import { ProjectZipError, readProjectEntries, storedSource } from './project-zip.ts';

const MIB = 1024 * 1024;

/** Why a file is not a project the farm keeps (plate version project design). */
export type ProjectRefusal = 'not_3mf' | 'sliced_file' | 'too_many_entries' | 'entry_too_large';

export class ProjectRefusedError extends Error {
  readonly code: ProjectRefusal;

  constructor(code: ProjectRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

const REFUSALS: Record<ProjectRefusal, string> = {
  not_3mf: 'This is not a 3MF project',
  sliced_file:
    'This is a sliced file packed without its models; save the project in the slicer and add that',
  too_many_entries: 'The 3MF has too many entries',
  entry_too_large: 'An entry of the 3MF is too large to read',
};

/** What attaching a project would give (plate version project design, "Checking that it belongs"). */
export interface ProjectCheck {
  /**
   * `matched`: a plate has the version's objects; `picked`: the person named the plate; `none`: no
   * plate has them; `pick`: the file names no objects and the project has several plates;
   * `unchecked`: a layout the farm does not read yet, kept as it is.
   */
  state: 'matched' | 'picked' | 'none' | 'pick' | 'unchecked';
  /** The plate the version was sliced from, from 1; null when none is known. */
  plate: number | null;
  /** Every plate of the project with its objects and copies, for a person to pick one. */
  plates: Array<{ index: number; objects: Array<{ name: string; copies: number }> }>;
  differences: SettingDifference[];
  slicer: { name: string | null; version: string | null };
  /** Whether attaching needs `accept=mismatch`. */
  mismatch: boolean;
}

/** What a project is checked against: the object names and the settings of a version's file. */
export interface ProjectTarget {
  objectNames: string[];
  settings: SlicerSettings | null;
}

/** Reads a stored project; throws `ProjectRefusedError` for what the farm does not keep. */
export async function readStoredProject(
  files: Pick<FileStore, 'open'>,
  file: StoredFile,
): Promise<Exclude<ProjectReading, { kind: 'refused' }>> {
  let reading: ProjectReading;
  try {
    reading = readSlicerProject(await readProjectEntries(storedSource(files, file)));
  } catch (error) {
    if (error instanceof ProjectZipError) throw new ProjectRefusedError(error.code, error.message);
    throw error;
  }
  if (reading.kind === 'refused') {
    throw new ProjectRefusedError(reading.reason, REFUSALS[reading.reason]);
  }
  return reading;
}

/**
 * Checks a project against a version's file: which plate, which settings differ, and whether a
 * person must accept it. `plate` is the plate a person picked; one the project lacks is ignored.
 */
export function checkProject(
  reading: Exclude<ProjectReading, { kind: 'refused' }>,
  target: ProjectTarget,
  plate?: number,
): { check: ProjectCheck; info: ProjectInfo } {
  const slicer = { name: reading.slicer.name, version: reading.slicer.version };
  if (reading.kind === 'unchecked') {
    return {
      check: {
        state: 'unchecked',
        plate: null,
        plates: [],
        differences: [],
        slicer,
        mismatch: false,
      },
      info: {
        plateIndex: null,
        slicer: { ...slicer, checked: false },
        objectSettings: [],
        differences: [],
      },
    };
  }
  const names = new Map(reading.objects.map((object) => [object.id, object.name]));
  const plates = reading.plates.map((each) => {
    const copies = new Map<string, number>();
    for (const id of each.objectIds) {
      const name = names.get(id) ?? id;
      copies.set(name, (copies.get(name) ?? 0) + 1);
    }
    return {
      index: each.index,
      objects: [...copies].map(([name, count]) => ({ name, copies: count })),
    };
  });
  const match = matchProjectPlate(reading, target.objectNames);
  const picked =
    plate !== undefined && reading.plates.some((each) => each.index === plate) ? plate : null;
  let state: ProjectCheck['state'] = match.kind;
  let index = match.kind === 'matched' ? match.plate : null;
  if (picked !== null && picked !== index) {
    state = 'picked';
    index = picked;
  }
  const differences = projectSettingsDifferences(reading.settings, target.settings);
  return {
    check: {
      state,
      plate: index,
      plates,
      differences,
      slicer,
      mismatch: state === 'none' || state === 'pick' || differences.length > 0,
    },
    info: {
      plateIndex: index,
      slicer: { ...slicer, checked: true },
      objectSettings: objectSettingsOf(reading, index),
      differences,
    },
  };
}

export type AttachResult =
  | { kind: 'attached'; check: ProjectCheck }
  | { kind: 'mismatch'; check: ProjectCheck };

export interface AttachOptions {
  accept: boolean;
  plate?: number;
  by: string | null;
}

export interface ProjectServiceDeps {
  files: FileStore;
  settings: SettingsRepository;
  plateFiles: PlateFileRepository;
  versionSettings: PlateVersionSettingsRepository;
  versionProjects: PlateVersionProjectRepository;
  uploads: PlateUploadRepository;
  fillBeds: Pick<FillBedRepository, 'get' | 'keep' | 'ofPlate'>;
  clock: Clock;
}

/**
 * The slicer projects of plate versions and waiting uploads (plate version project design): stores a
 * 3MF, checks that it belongs and attaches it. A check stores the bytes too and registers no use, so
 * the hourly cleanup removes them unless an attach follows.
 */
export class ProjectService {
  readonly #deps: ProjectServiceDeps;

  constructor(deps: ProjectServiceDeps) {
    this.#deps = deps;
  }

  /** The farm's limit for a project, in bytes. */
  async maxBytes(): Promise<number> {
    return effectiveSettings(await this.#deps.settings.farm(), {}).projectMaxMiB * MIB;
  }

  /** Stores a project's bytes; a file that is no zip throws `ProjectRefusedError` (`not_3mf`). */
  async store(source: Readable): Promise<StoredFile> {
    try {
      return await this.#deps.files.put(source, PROJECT_KIND, { maxBytes: await this.maxBytes() });
    } catch (error) {
      if (error instanceof FileStorageError && error.code === 'file_type_not_allowed') {
        throw new ProjectRefusedError('not_3mf', REFUSALS.not_3mf);
      }
      throw error;
    }
  }

  /** What a version's project is checked against; null when there is no such version. */
  async versionTarget(versionId: string): Promise<ProjectTarget> {
    const objects = await this.#deps.plateFiles.objects(versionId);
    const settings = await this.#deps.versionSettings.get(versionId);
    return {
      objectNames: objects.map((object) => object.name),
      settings: settings?.settings ?? null,
    };
  }

  uploadTarget(upload: PlateUpload): ProjectTarget {
    return {
      objectNames: upload.analysis.objects.map((object) => object.name),
      settings: upload.analysis.settings ?? null,
    };
  }

  async check(file: StoredFile, target: ProjectTarget, plate?: number): Promise<ProjectCheck> {
    return checkProject(await readStoredProject(this.#deps.files, file), target, plate).check;
  }

  /** Attaches a project to a version, replacing one it had, unless it needs accepting. */
  async attachToVersion(
    versionId: string,
    file: StoredFile,
    options: AttachOptions,
  ): Promise<AttachResult> {
    const reading = await readStoredProject(this.#deps.files, file);
    const { check, info } = checkProject(
      reading,
      await this.versionTarget(versionId),
      options.plate,
    );
    if (check.mismatch && !options.accept) return { kind: 'mismatch', check };
    await this.#deps.versionProjects.attach(
      versionId,
      file.sha256,
      info,
      options.by,
      this.#deps.clock.now(),
    );
    return { kind: 'attached', check };
  }

  /**
   * Attaches a project to a waiting or one-off upload; confirming or linking the upload moves it to
   * the version.
   */
  async attachToUpload(
    uploadId: string,
    file: StoredFile,
    options: AttachOptions,
  ): Promise<AttachResult> {
    const upload = await this.#deps.uploads.get(uploadId);
    if (upload === null) throw new UploadNotFoundError(uploadId);
    if (upload.state !== 'waiting' && upload.state !== 'one_off') {
      throw new UploadStateError(upload.state);
    }
    const reading = await readStoredProject(this.#deps.files, file);
    const { check } = checkProject(reading, this.uploadTarget(upload), options.plate);
    if (check.mismatch && !options.accept) return { kind: 'mismatch', check };
    await this.#deps.uploads.setProject(uploadId, file.sha256);
    return { kind: 'attached', check };
  }

  /** The upload's project as its version will keep it; null when it has none or it cannot be read. */
  async infoForUpload(upload: PlateUpload): Promise<ProjectInfo | null> {
    if (upload.projectSha256 === null) return null;
    const file = await this.#deps.files.stat(upload.projectSha256);
    if (file === null) return null;
    try {
      const reading = await readStoredProject(this.#deps.files, file);
      return checkProject(reading, this.uploadTarget(upload)).info;
    } catch (error) {
      if (error instanceof ProjectRefusedError) return null;
      throw error;
    }
  }

  /**
   * Keeps the project of filled beds, given in the order of its plates, for the plates that wait for
   * their files (fill the plate design 6). `gone` for a bed the farm does not have, `mismatch` when
   * the project's plates do not hold what the beds hold.
   */
  async keepForBeds(
    bedIds: readonly string[],
    file: StoredFile,
  ): Promise<{ kind: 'kept'; plateIds: string[] } | { kind: 'gone' } | { kind: 'mismatch' }> {
    const beds = await this.#deps.fillBeds.get(bedIds);
    if (beds.length !== bedIds.length) return { kind: 'gone' };
    const { plates } = await this.check(file, { objectNames: [], settings: null });
    const fits =
      plates.length === beds.length &&
      beds.every(({ objects, count }, i) =>
        sameSet(
          (plates[i]?.objects ?? []).map(({ name, copies }) => ({ name, count: copies })),
          objects.map((object) => ({ ...object, count: object.count * count })),
        ),
      );
    if (!fits) return { kind: 'mismatch' };
    return { kind: 'kept', plateIds: await this.#deps.fillBeds.keep(bedIds, file.sha256) };
  }

  /** The bed a plate without a version waits for, with its project; null for any other plate. */
  bedOfPlate(plateId: string): Promise<BedOfPlate | null> {
    return this.#deps.fillBeds.ofPlate(plateId);
  }

  /**
   * The project of the bed the upload was sliced from, for a plate that waits for it: null when the
   * upload has other objects or settings than the bed has there, or the project has no settings.
   */
  async forUploadOf(
    upload: PlateUpload,
    plateId: string,
  ): Promise<{ sha256: string; info: ProjectInfo } | null> {
    const project = (await this.bedOfPlate(plateId))?.project ?? null;
    const file = project === null ? null : await this.#deps.files.stat(project.sha256);
    if (project === null || file === null) return null;
    const target = this.uploadTarget(upload);
    const picked = target.objectNames.length === 0 ? project.plate : undefined;
    const reading = await readStoredProject(this.#deps.files, file);
    const { check, info } = checkProject(reading, target, picked);
    if (check.plate !== project.plate || check.mismatch) return null;
    // It would say that the file was sliced with the settings it has none of.
    if (reading.kind === 'project' && isBare(reading.settings ?? {})) return null;
    return { sha256: project.sha256, info };
  }

  project(versionId: string): Promise<StoredProject | null> {
    return this.#deps.versionProjects.get(versionId);
  }

  /**
   * The objects of the version's plate in its project, with the copies of each; null without a
   * project whose plate the farm knows.
   */
  async plateObjects(versionId: string): Promise<Array<{ name: string; copies: number }> | null> {
    const project = await this.project(versionId);
    if (project === null || project.plateIndex === null) return null;
    const file = await this.#deps.files.stat(project.sha256);
    if (file === null) return null;
    const { plates } = await this.check(file, { objectNames: [], settings: null });
    return plates.find((plate) => plate.index === project.plateIndex)?.objects ?? null;
  }

  /** Removes a version's project; false when it had none. */
  remove(versionId: string): Promise<boolean> {
    return this.#deps.versionProjects.remove(versionId);
  }

  get files(): FileStore {
    return this.#deps.files;
  }
}
