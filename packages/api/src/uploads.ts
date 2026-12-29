import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import {
  autoVersionFits,
  bedNames,
  type Clock,
  type ConfirmedObject,
  callSafely,
  copyRoleMap,
  createGcodeReader,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  fillBedObjects,
  formatThumbnailList,
  type GcodeAnalysis,
  linkFits,
  matchFillBed,
  matchPlate,
  matchProfile,
  type NewestVersion,
  objectBaseName,
  oneOffRemoveAt,
  type ProfileCandidate,
  plateBaseName,
  proposeObjectMap,
  type RoleSlot,
  type SlotFeed,
  type UploadAnalysis,
  type UploadNotice,
  type UploadProposal,
  uploadAnalysis,
  uploadReasons,
} from '@plastic-barrel/core';
import {
  type AccountRepository,
  CatalogRuleError,
  type ColourRepository,
  FileStorageError,
  type FileStore,
  type FillBedRepository,
  fillOverrides,
  GCODE_KIND,
  IMAGE_KIND,
  MARKED_COPY_RECIPE,
  type PartRepository,
  type PlateFileRepository,
  type PlateRepository,
  type PlateUpload,
  type PlateUploadRepository,
  type PlateVersionProjectRepository,
  type PlateVersionSettingsRepository,
  type PrinterModelRecord,
  type PrinterModelRepository,
  type PrinterProfileRecord,
  type ProductRepository,
  type ProjectInfo,
  type SettingsRepository,
  type SlicerPlateKey,
  type SlicerPlateLinkRepository,
  type StoredFile,
  type StoredPlateVersion,
  UploadNotFoundError,
  UploadStateError,
  type WaitingBed,
} from '@plastic-barrel/db';
import { namedParts, readPlateMatching } from './plate-matching.ts';

/** What a person confirms an upload into (M2b spec 2.4). */
export interface ConfirmInput {
  profileId: string;
  plate: { id: string } | { name: string; requiredTags: string[] };
  /** Whether the plate's code takes the parts off the bed; left out, the plate stays as it is. */
  clearsItself?: boolean;
  /**
   * One entry per object of the file, in file order, naming the object: its part, a new part made
   * on the spot, or `partId` null for "not a part". A file without objects names its parts with
   * `count`, the number one print gives; with objects each entry is one piece.
   */
  objects: Array<
    | { object: string; partId: string | null; count?: number }
    | { object: string; newPart: { name: string }; count?: number }
  >;
  /**
   * Which slot prints each colour of each part; a new part, which has one colour, is named by its
   * `newPart` name. Left out, the map fills itself or copies the newest version's.
   */
  roles?: Array<RoleSlot | { newPart: string; slot: number }>;
  slots: Array<{ slot: number; filamentProfileId: string; grams: number; feed: SlotFeed }>;
  durationS: number | null;
  bedTempC: number | null;
  /**
   * Products that take the file's parts, made or extended with the plate: a new product by name, or
   * lines added to an existing one. A new part is named by its `newPart` name.
   */
  products?: Array<{
    product: { id: string } | { name: string };
    lines: Array<{ part: { id: string } | { newPart: string }; quantity: number }>;
  }>;
  /**
   * For an upload sent from a slicer plate: link that slicer plate to the plate the file goes to,
   * or move its link there (OrcaSlicer plugin design, "Remember"). A slicer plate remembered as
   * **Print once** becomes a link to the plate (plain printing 8.3).
   */
  rememberSlicerPlate?: boolean;
  /**
   * Make the new plate a service plate (plain printing 9): every object is "not a part", with no
   * roles and no products. Only with a new plate.
   */
  service?: boolean;
}

export type ReceiveResult =
  | { kind: 'waiting'; upload: PlateUpload }
  /** Kept as a one-off file, as `oneOff` asked. */
  | { kind: 'one_off'; upload: PlateUpload }
  | { kind: 'version_added'; version: StoredPlateVersion; plateName: string }
  | { kind: 'already'; plateName: string; versionNumber: number; versionId: string };

/** Where a file came from and who sent it. */
export interface ReceiveMeta {
  name: string;
  source: 'browser' | 'api' | 'slicer' | 'printer';
  by: string | null;
  /** The slicer endpoint it came through, with its printer profile; null for the browser and the API. */
  endpoint: { id: string | null; profileId: string } | null;
  printRequested?: boolean;
  /**
   * Keep the file as a one-off file rather than a plate's version (plain printing 2.2): no target,
   * no version made and nobody told that it waits, even for the bytes of a version's file. The kept
   * one-off upload of the same bytes for the endpoint's profile answers again.
   */
  oneOff?: boolean;
  /** The printer and path of a file imported from a printer, whose profile is the `endpoint`'s (R16). */
  printer?: { id: string; name: string; path: string };
  /**
   * The slicer plate a farm plugin sent the file from (OrcaSlicer plugin design, release 2). Left
   * out when the slicer named no project: the file then finds and makes no link.
   */
  slicerPlate?: {
    projectName: string;
    plateKey: string;
    /** Link the slicer plate to the target plate; false for a sender who may not confirm files. */
    remember: boolean;
  };
  /** What the sender chose in the plugin's window; left out for one who may not confirm files. */
  choice?: {
    /** A plate of the endpoint's profile, a new plate's name, or null to leave it to the farm. */
    target: { plateId: string } | { newPlateName: string } | null;
    /** Make the version at once when the file fits, without the farm's `plateAutoVersion`. */
    autoVersion: boolean;
    /**
     * With a new plate's name: make it a service plate (plain printing 9.2), at once when the file
     * was sliced for the endpoint's profile.
     */
    service?: boolean;
  };
}

/** A send's target as the farm takes it: an active plate of the endpoint's profile, or a new plate. */
type Target = { plate: { id: string; name: string } } | { newPlateName: string } | null;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A confirmation that does not fit its upload, such as an object map for other objects
 * (`invalid_object_map`), a service plate with parts, roles or products (`service_yields`) or a
 * service plate asked of an existing plate (`service_needs_new_plate`).
 */
export class UploadInputError extends Error {
  readonly code: 'invalid_object_map' | 'service_yields' | 'service_needs_new_plate';

  constructor(message: string, code: UploadInputError['code'] = 'invalid_object_map') {
    super(message);
    this.code = code;
  }
}

export { UploadNotFoundError, UploadStateError };

/**
 * Refuses a service plate that would yield parts or carry roles or products, and one asked of an
 * existing plate: whether a plate is a service plate is fixed when it is made (plain printing 9.2).
 */
/** Whether every object is known, and they are the parts of these others in the same counts. */
function sameParts(
  objectMap: UploadProposal['objectMap'],
  others: readonly ConfirmedObject[],
): boolean {
  const parts = (all: ReadonlyArray<{ partId: string | null }>) =>
    all.map(({ partId }) => partId ?? '').sort();
  return (
    objectMap.every(({ newPartName }) => newPartName === null) &&
    JSON.stringify(parts(objectMap)) === JSON.stringify(parts(others))
  );
}

function refuseServiceParts(input: ConfirmInput): void {
  if ('id' in input.plate) {
    throw new UploadInputError(
      'Only a new plate can be made a service plate',
      'service_needs_new_plate',
    );
  }
  const parts = input.objects.some((entry) => 'newPart' in entry || entry.partId !== null);
  if (parts || (input.roles ?? []).length > 0 || (input.products ?? []).length > 0) {
    throw new UploadInputError('A service plate yields no parts', 'service_yields');
  }
}

export interface UploadDeps {
  uploads: PlateUploadRepository;
  plateFiles: PlateFileRepository;
  versionSettings: PlateVersionSettingsRepository;
  versionProjects: PlateVersionProjectRepository;
  /** Reads the slicer project of an upload as its version will keep it. */
  projects?: {
    infoForUpload(upload: PlateUpload): Promise<ProjectInfo | null>;
    /** The project the farm keeps for a plate that waits for this very file. */
    forUploadOf(
      upload: PlateUpload,
      plateId: string,
    ): Promise<{ sha256: string; info: ProjectInfo } | null>;
  };
  plates: PlateRepository;
  parts: PartRepository;
  products: ProductRepository;
  colours: ColourRepository;
  models: PrinterModelRepository;
  files: FileStore;
  settings: SettingsRepository;
  clock: Clock;
  accounts: AccountRepository;
  farm: Pick<FarmRuntime, 'announce' | 'closeAbout'>;
  hooks: FarmHooks;
  /** Slicer plates linked to farm plates (OrcaSlicer plugin design, release 2). */
  slicerLinks: Pick<SlicerPlateLinkRepository, 'find' | 'put'>;
  /** Beds the farm laid out whose first file is still to come (fill the plate design 6). */
  fillBeds: Pick<FillBedRepository, 'waiting' | 'markSent' | 'release' | 'aliases'>;
  /** Records a confirmed file on the printer it was imported from (R16). */
  adoptFile?: (input: {
    printerId: string;
    path: string;
    versionId: string;
    sha256: string;
  }) => Promise<void>;
  /** Told when a plate has a new version, once its files are attached (M2b spec 3.3). */
  versionAdded?: (versionId: string) => Promise<void>;
  /** Called after a confirmed file filled in values of its profile, such as its thumbnail sizes. */
  profileValuesFilled?: () => void;
  /** Told when an `uploadChanged` listener fails; the change itself stands. */
  onHookError?: (error: unknown, tap: string) => void;
}

/**
 * The thumbnail list a file carries in Orca's form, or null when it has none. An upload stored before
 * the sizes were read lacks the field.
 */
function sizesOf(analysis: UploadAnalysis): string | null {
  const list = formatThumbnailList(analysis.thumbnailSizes ?? []);
  return list === '' ? null : list;
}

/**
 * Reads a stored gcode file as a stream, line by line, so a large file never sits in memory. An
 * aborted `signal` ends the read with the signal's reason.
 */
export async function readStoredGcode(
  files: Pick<FileStore, 'open'>,
  file: StoredFile,
  signal?: AbortSignal,
): Promise<GcodeAnalysis> {
  signal?.throwIfAborted();
  const reader = createGcodeReader();
  const input = await files.open(file);
  const stop = () => input.destroy(signal?.reason);
  signal?.addEventListener('abort', stop, { once: true });
  let ended = true;
  input.on('data', (chunk: Buffer) => {
    ended = chunk.at(-1) === 0x0a;
  });
  try {
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) reader.line(line);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
  signal?.throwIfAborted();
  return reader.finish({ openLastLine: !ended });
}

/**
 * Takes gcode files in, reads them and turns them into plate versions (M2b spec 2.1 to 2.4): a
 * file waits for a person, or, from a slicer endpoint, becomes the next version of its plate by
 * itself when it matches the newest one. Every stored file is read as a stream, line by line, so a
 * large file never sits in memory.
 */
export class UploadService {
  readonly #deps: UploadDeps;

  constructor(deps: UploadDeps) {
    this.#deps = deps;
  }

  /** Reads a stored file and answers what became of it. */
  async receive(file: StoredFile, meta: ReceiveMeta): Promise<ReceiveResult> {
    const { uploads, plateFiles, slicerLinks } = this.#deps;
    const slicer = meta.slicerPlate;
    const choice = meta.choice;
    const linkKey: SlicerPlateKey | null =
      slicer === undefined || meta.endpoint === null
        ? null
        : {
            printerProfileId: meta.endpoint.profileId,
            projectName: slicer.projectName,
            plateKey: slicer.plateKey,
          };
    const oneOff = meta.oneOff === true;
    const target =
      meta.endpoint === null || oneOff
        ? null
        : await this.#target(choice?.target ?? null, meta.endpoint.profileId);
    // The send asked for the link, whatever becomes of the file.
    if (linkKey !== null && slicer?.remember === true && target !== null && 'plate' in target) {
      await slicerLinks.put(linkKey, target.plate.id, meta.by, this.#deps.clock.now());
    }
    if (oneOff) {
      // The same file printed once again stays one one-off file.
      const kept = await uploads.findOneOffBySha(file.sha256, meta.endpoint?.profileId ?? null);
      if (kept !== null) return { kind: 'one_off', upload: kept };
    }
    // The same bytes as a version's file are that version, whatever the file is called now; a
    // person who prints them once asked for no version (plain printing 3.5).
    const known = oneOff ? null : await plateFiles.versionOfOriginal(file.sha256);
    if (known !== null) {
      // People send a file again to repair it. Storing it mended the original, and the marker gives
      // the same bytes each time, so writing the marked copy over mends what the printers get.
      await this.#mark(file, known.versionId);
      return {
        kind: 'already',
        plateName: known.plateName,
        versionNumber: known.versionNumber,
        versionId: known.versionId,
      };
    }
    const analysis = await this.#analyse(file);
    const candidates = await this.#candidates();
    const matched = matchProfile(analysis, candidates, meta.endpoint?.profileId ?? null);
    const { profileId } = matched;
    const mismatch =
      matched.mismatch !== null && meta.printer !== undefined
        ? { ...matched.mismatch, takenFrom: meta.printer.name }
        : matched.mismatch;
    if (profileId !== null) await this.#createFilamentProfiles(analysis, profileId);
    // A file sliced for another profile than its endpoint's may be linked to its own profile.
    const own = mismatch === null ? null : matchProfile(analysis, candidates, null).profileId;
    if (own !== null && own !== profileId) await this.#createFilamentProfiles(analysis, own);

    const matching = await readPlateMatching(this.#deps);
    const { plates: all, names: parts } = matching;
    const baseName = plateBaseName(meta.name);
    const objects = analysis.objects.map((object) => object.name);
    const link = target === null && linkKey !== null ? await slicerLinks.find(linkKey) : null;
    const linked = all.find(
      (p) =>
        p.id === link?.plateId &&
        !p.archived &&
        p.printerProfileId === profileId &&
        linkFits(objects, matching.candidate(p), parts, matching.known),
    );
    const targetPlate = target !== null && 'plate' in target ? target.plate.id : null;
    // A plate named in the window or linked by a person comes before the bed's own.
    const chosen = targetPlate ?? linked?.id ?? null;
    const waitingBed =
      slicer === undefined || profileId === null || (target !== null && targetPlate === null)
        ? null
        : matchFillBed({ ...slicer, objects }, await this.#deps.fillBeds.waiting(profileId));
    const bed = chosen === null || waitingBed?.plateId === chosen ? waitingBed : null;
    const matchedPlate =
      target === null && linked === undefined && bed === null && profileId !== null
        ? matchPlate({ baseName, objects }, matching.candidates(profileId), parts, matching.known)
        : null;
    const plateId = chosen ?? bed?.plateId ?? matchedPlate?.plateId ?? null;
    const plate = plateId === null ? null : (all.find((p) => p.id === plateId) ?? null);
    const newPlateName = target !== null && 'newPlateName' in target ? target.newPlateName : null;
    const waiting = await uploads.findWaitingBySha(file.sha256);
    if (waiting !== null) {
      return oneOff
        ? { kind: 'one_off', upload: await this.makeOneOff(waiting.id, meta.by) }
        : { kind: 'waiting', upload: waiting };
    }

    // A re-slice is compared with the current version, else the newest (plate current version 4.4).
    const newestVersion = plate === null ? null : matching.compared(plate);
    const previous = newestVersion === null ? null : await plateFiles.objects(newestVersion.id);
    const ofBed = bed === null ? null : fillBedObjects(objects, bed);
    const given = bed === null ? undefined : bedNames(objects, bed);
    const objectMap = proposeObjectMap(objects, parts, previous, matching.known, given);
    const proposal = {
      profileId,
      plateId,
      newPlateName: newPlateName ?? baseName,
      objectMap,
      mismatch,
    };
    const newest =
      newestVersion === null || previous === null
        ? null
        : await this.#newest(
            newestVersion,
            // A person who renamed the parts of a bed changed nothing on it.
            bed !== null && sameParts(objectMap, previous)
              ? objects
              : previous.map((object) => object.name),
          );
    const reasons = uploadReasons({ analysis, proposal, newest });
    const upload = await uploads.create({
      originalName: meta.name,
      source: meta.source,
      sentBy: meta.by,
      slicerEndpointId: meta.endpoint?.id ?? null,
      sourcePrinterId: meta.printer?.id ?? null,
      sourcePath: meta.printer?.path ?? null,
      sha256: file.sha256,
      thumbnailSha256: await this.#storeThumbnail(analysis),
      printRequested: meta.printRequested ?? false,
      slicerPlate:
        slicer === undefined
          ? null
          : {
              projectName: slicer.projectName,
              plateKey: slicer.plateKey,
              remember: slicer.remember,
              newPlateName,
              service: newPlateName !== null && choice?.service === true,
            },
      analysis: uploadAnalysis(analysis),
      proposal,
      reasons,
    });

    if (oneOff) return { kind: 'one_off', upload: await this.makeOneOff(upload.id, meta.by) };

    // A person who picked the target decided in the plugin's window; the farm's switch is for the rest.
    // The same parts alone do not make a version without a person: the link or the file's name must
    // point at the plate too, since another object may carry a name as general as "Model".
    const settings = effectiveSettings(await this.#deps.settings.farm(), {});
    const autoVersion =
      target === null
        ? meta.source === 'slicer' &&
          settings.plateAutoVersion === 'on' &&
          matchedPlate?.named !== false
        : choice?.autoVersion === true;
    // A service plate maps nothing to parts, so the window's choice is enough (plain printing 9.2).
    const service = newPlateName !== null && choice?.service === true;
    if (
      newPlateName !== null &&
      (autoVersion || service) &&
      profileId !== null &&
      mismatch === null
    ) {
      const made = service
        ? await this.#newServicePlate(upload, analysis, profileId, newPlateName, all)
        : await this.#newPlate(upload, analysis, profileId, newPlateName, all);
      if (made !== null) {
        if (linkKey !== null && slicer?.remember === true) {
          await slicerLinks.put(linkKey, made.plateId, meta.by, this.#deps.clock.now());
        }
        await this.#tell('plate_version_added', meta.by, {
          ...this.#notice(upload, newPlateName),
          plateId: made.plateId,
          uploadId: null,
          versionNumber: made.version.number,
          reasons: [],
        });
        return { kind: 'version_added', version: made.version, plateName: newPlateName };
      }
    }
    if (plate !== null && mismatch === null) {
      let version: StoredPlateVersion | null = null;
      if (newestVersion !== null) {
        if (autoVersion && autoVersionFits(analysis, newest)) {
          version = await this.#autoVersion(
            upload,
            analysis,
            plate.printerProfileId,
            plate.id,
            newestVersion,
            proposal.objectMap,
          );
        }
      } else if (bed !== null && ofBed !== null && (target === null || choice?.autoVersion)) {
        // Whoever asked for the plate said what goes there, whatever the farm's switch says.
        version = await this.#firstVersion(upload, analysis, plate, bed, ofBed);
      }
      if (version !== null) {
        if (bed !== null) {
          // The sender's own choice about the link was taken with the target above.
          if (linkKey !== null && target === null) {
            await slicerLinks.put(linkKey, plate.id, bed.madeBy, this.#deps.clock.now());
          }
          await this.#deps.fillBeds.markSent(bed.id, this.#deps.clock.now());
        }
        await this.#tell('plate_version_added', meta.by, {
          ...this.#notice(upload, plate.name),
          uploadId: null,
          versionNumber: version.number,
          reasons: [],
        });
        return { kind: 'version_added', version, plateName: plate.name };
      }
    }

    // The person who dropped a file in the browser is linking it in the dialog already.
    if (meta.source !== 'browser') {
      await this.#tell('upload_waiting', meta.by, this.#notice(upload, plate?.name ?? null));
    }
    await this.#announceWaiting();
    return { kind: 'waiting', upload };
  }

  /**
   * Makes the upload the next version of a plate, new or existing, in one transaction (M2b spec
   * 2.4): new parts, the version with its slots, feeds, roles and pause changes, its original, its
   * marked copy and its thumbnail, its objects, and the upload confirmed. Parts without a picture
   * take the thumbnail. A one-off upload's runs become the version's runs and land nothing (plain
   * printing 8.2); `service` makes a new service plate (plain printing 9).
   */
  async confirm(
    uploadId: string,
    input: ConfirmInput,
    by: string | null,
  ): Promise<StoredPlateVersion> {
    const { uploads, plateFiles, plates, parts, products, files } = this.#deps;
    const upload = await uploads.get(uploadId);
    if (upload === null) throw new UploadNotFoundError(uploadId);
    if (upload.state !== 'waiting' && upload.state !== 'one_off') {
      throw new UploadStateError(upload.state);
    }
    if (input.service === true) refuseServiceParts(input);
    const objects = upload.analysis.objects;
    if (
      objects.length > 0 &&
      (input.objects.length !== objects.length ||
        input.objects.some((entry, i) => entry.object !== objects[i]?.name))
    ) {
      throw new UploadInputError('The object map names other objects than the file has');
    }
    const original = await files.stat(upload.sha256);
    if (original === null) throw new UploadNotFoundError(uploadId);
    const versionId = randomUUID();
    const marked = await this.#mark(original, versionId);
    // The project is read before the transaction: reading a zip is slow next to a row lock.
    const project = await this.#projectFor(upload, input.plate, by);

    let filled = false;
    let released: string[] = [];
    const version = await uploads.transaction(async (trx) => {
      let plateId: string;
      if ('id' in input.plate) {
        const plate = await plates.get(input.plate.id);
        if (plate === null) throw new CatalogRuleError('not_found', 'No such plate');
        if (plate.printerProfileId !== input.profileId) {
          throw new CatalogRuleError(
            'foreign_profile',
            `${plate.name} is sliced for another printer profile`,
          );
        }
        plateId = plate.id;
        const { clearsItself = plate.clearsItself } = input;
        if (clearsItself !== plate.clearsItself)
          await plates.update(plateId, { clearsItself }, trx);
      } else {
        const plate = await plates.create(
          {
            name: input.plate.name.trim(),
            printerProfileId: input.profileId,
            requiredTags: input.plate.requiredTags,
            service: input.service === true,
            clearsItself: input.clearsItself === true,
          },
          trx,
        );
        plateId = plate.id;
      }
      const made = new Map<string, { id: string; roleId: string | null }>();
      const partOf: Array<string | null> = [];
      for (const entry of input.objects) {
        if ('newPart' in entry) {
          const name = entry.newPart.name.trim();
          const key = name.toLowerCase();
          let part = made.get(key);
          if (part === undefined) {
            const created = await parts.create(name, trx);
            part = { id: created.id, roleId: created.roles[0]?.id ?? null };
            made.set(key, part);
          }
          partOf.push(part.id);
        } else partOf.push(entry.partId);
      }
      const yields: Record<string, number> = {};
      input.objects.forEach((entry, i) => {
        const partId = partOf[i];
        if (partId === null || partId === undefined) return;
        yields[partId] = (yields[partId] ?? 0) + (objects.length > 0 ? 1 : (entry.count ?? 1));
      });
      const stored = await plates.addVersion(
        plateId,
        {
          id: versionId,
          yields,
          // The file's own reading: a person confirms profiles and grams, not the rest.
          slots: input.slots.map((slot) => {
            const read = upload.analysis.slots.find((one) => one.slot === slot.slot);
            return {
              ...slot,
              nozzleC: read?.nozzleC ?? null,
              ...(read?.density == null ? {} : { slicerDensity: read.density }),
            };
          }),
          ...(input.roles === undefined
            ? {}
            : {
                roles: input.roles.map((entry): RoleSlot => {
                  if (!('newPart' in entry)) return entry;
                  const part = made.get(entry.newPart.trim().toLowerCase());
                  if (part === undefined || part.roleId === null) {
                    throw new UploadInputError(`No new part is called ${entry.newPart}`);
                  }
                  return { partId: part.id, roleId: part.roleId, slot: entry.slot };
                }),
              }),
          durationS: input.durationS,
          bedTempC: input.bedTempC,
          pauseChanges: upload.analysis.pauseChanges,
          repeat: upload.analysis.repeat ?? null,
        },
        trx,
      );
      // The first file of a profile tells which thumbnails its printers take; a value is never replaced.
      filled = await fillOverrides(
        trx,
        'profile',
        input.profileId,
        { serviceThumbnails: sizesOf(upload.analysis) },
        this.#deps.clock.now(),
      );
      await plateFiles.attach(trx, versionId, 'original', upload.sha256);
      await plateFiles.attach(trx, versionId, 'marked', marked.sha256);
      // An upload stored before settings were read lacks them; the background pass reads its file.
      if (upload.analysis.settings !== undefined) {
        await this.#deps.versionSettings.put(
          versionId,
          upload.analysis.settings,
          upload.createdAt,
          trx,
        );
      }
      if (project !== null) {
        await this.#deps.versionProjects.attach(
          versionId,
          project.sha256,
          project.info,
          by,
          this.#deps.clock.now(),
          trx,
        );
      }
      if (upload.thumbnailSha256 !== null) {
        await plateFiles.attach(trx, versionId, 'thumbnail', upload.thumbnailSha256);
        for (const partId of Object.keys(yields)) {
          await parts.pictureIfNone(trx, partId, upload.thumbnailSha256);
        }
      }
      if (objects.length > 0) {
        await plateFiles.setObjects(
          trx,
          versionId,
          objects.map((object, i) => ({
            name: object.name,
            outline: object.outline,
            partId: partOf[i] ?? null,
          })),
        );
      }
      for (const { product, lines } of input.products ?? []) {
        const bom = lines.map(({ part, quantity }) => {
          if ('id' in part) return { partId: part.id, quantity, margin: null };
          const newPart = made.get(part.newPart.trim().toLowerCase());
          if (newPart === undefined) {
            throw new UploadInputError(`No new part is called ${part.newPart}`);
          }
          return { partId: newPart.id, quantity, margin: null };
        });
        if ('id' in product) await products.addLines(product.id, bom, trx);
        else
          await products.create({ name: product.name.trim(), customerId: null, lines: bom }, trx);
      }
      if (input.rememberSlicerPlate === true && upload.slicerPlate !== null) {
        await this.#deps.slicerLinks.put(
          {
            printerProfileId: input.profileId,
            projectName: upload.slicerPlate.projectName,
            plateKey: upload.slicerPlate.plateKey,
          },
          plateId,
          by,
          this.#deps.clock.now(),
          trx,
        );
      }
      await uploads.markConfirmed(trx, upload.id, versionId, by);
      // The plate waits for its bed's file no longer.
      if ('id' in input.plate) released = await this.#deps.fillBeds.release(trx, plateId);
      return { ...stored, hasFile: true };
    });
    await files.purge(released);
    if (upload.sourcePrinterId !== null && upload.sourcePath !== null) {
      await this.#deps
        .adoptFile?.({
          printerId: upload.sourcePrinterId,
          path: upload.sourcePath,
          versionId: version.id,
          sha256: upload.sha256,
        })
        .catch((error: unknown) => this.#deps.onHookError?.(error, 'adoptFile'));
    }
    if (filled) this.#deps.profileValuesFilled?.();
    await this.#tellVersionAdded(version.id);
    await this.#decided(uploadId);
    return version;
  }

  /**
   * The slicer project the version takes: the upload's own, else the one the farm keeps for the plate
   * when a person links the file sliced from it. The plugin sends its project after the version is
   * made by itself, and only `files.confirm` may replace one, so that version starts without.
   */
  async #projectFor(
    upload: PlateUpload,
    plate: ConfirmInput['plate'],
    by: string | null,
  ): Promise<{ sha256: string; info: ProjectInfo } | null> {
    const { projects } = this.#deps;
    if (upload.projectSha256 !== null) {
      const info = (await projects?.infoForUpload(upload)) ?? null;
      return info === null ? null : { sha256: upload.projectSha256, info };
    }
    if (by === null || !('id' in plate)) return null;
    return (await projects?.forUploadOf(upload, plate.id)) ?? null;
  }

  /**
   * Makes a re-slice the plate's next version with the newest version's maps (M2b spec 2.4): the
   * object map by object name, the yields of a file without objects as they were, and the colour map
   * copied by `addVersion`. Null when the version cannot be stored as it is, such as when a part
   * gained a colour the copied map does not cover; the upload then waits for a person.
   */
  async #autoVersion(
    upload: PlateUpload,
    analysis: GcodeAnalysis,
    profileId: string,
    plateId: string,
    newest: StoredPlateVersion,
    objectMap: Array<{ object: string; partId: string | null }>,
  ): Promise<StoredPlateVersion | null> {
    const objects: ConfirmInput['objects'] =
      analysis.objects.length > 0
        ? objectMap.map((entry) => ({ object: entry.object, partId: entry.partId }))
        : Object.entries(newest.yields).map(([partId, count]) => ({ object: '', partId, count }));
    try {
      return await this.confirm(
        upload.id,
        {
          profileId,
          plate: { id: plateId },
          objects,
          slots: analysis.slots.map((slot, i) => {
            const before = newest.slots[i];
            if (before === undefined) throw new Error('A slot of the newest version is missing');
            return {
              slot: slot.slot,
              filamentProfileId: before.filamentProfileId,
              grams: slot.grams ?? before.grams,
              feed: slot.feed,
            };
          }),
          durationS: analysis.printTimeS ?? newest.durationS,
          bedTempC: analysis.slots[0]?.firstLayerBedC ?? newest.bedTempC,
        },
        null,
      );
    } catch (error) {
      if (error instanceof CatalogRuleError || error instanceof UploadInputError) return null;
      throw error;
    }
  }

  /**
   * Makes the first file of a filled bed version 1 of the bed's plate (fill the plate design 6): the
   * parts and colours are the source version's, and every slot finds exactly one filament profile of
   * the profile by name. Null when a slot does not or the version cannot be stored so, such as a
   * part with colours the source has no map for; the upload then waits for a person.
   */
  async #firstVersion(
    upload: PlateUpload,
    analysis: GcodeAnalysis,
    plate: { id: string; printerProfileId: string },
    bed: WaitingBed,
    confirmed: ConfirmedObject[],
  ): Promise<StoredPlateVersion | null> {
    const slots = await this.#slotsByName(analysis, plate.printerProfileId);
    if (slots === null) return null;
    const objects =
      confirmed.length > 0
        ? confirmed.map(({ name, partId }) => ({ object: name, partId }))
        : bed.objects.map(({ partId, count }) => ({
            object: '',
            partId: partId ?? null,
            count: count * bed.count,
          }));
    const roles = await this.#rolesOf(bed, new Set(objects.map(({ partId }) => partId)), slots);
    try {
      return await this.confirm(
        upload.id,
        {
          profileId: plate.printerProfileId,
          plate: { id: plate.id },
          objects,
          ...(roles === null ? {} : { roles }),
          slots,
          durationS: analysis.printTimeS,
          bedTempC: analysis.slots[0]?.firstLayerBedC ?? null,
        },
        null,
      );
    } catch (error) {
      if (error instanceof CatalogRuleError || error instanceof UploadInputError) return null;
      throw error;
    }
  }

  /** The source version's colour map for the parts on the bed; null when it does not fit the slots. */
  async #rolesOf(
    bed: WaitingBed,
    partIds: ReadonlySet<string | null>,
    slots: ConfirmInput['slots'],
  ): Promise<RoleSlot[] | null> {
    const { plates, parts } = this.#deps;
    const source = bed.sourceVersionId === null ? null : await plates.version(bed.sourceVersionId);
    if (source === null) return null;
    return copyRoleMap(
      { ...source, roles: source.roles.filter((role) => partIds.has(role.partId)) },
      slots.map((slot) => ({ ...slot, nozzleC: null })),
      (await parts.list({ archived: false })).filter((part) => partIds.has(part.id)),
    );
  }

  /**
   * The target a send named, as the farm takes it: a plate that is not an active plate of the
   * endpoint's profile is no target, and nor is a blank name.
   */
  async #target(
    target: NonNullable<ReceiveMeta['choice']>['target'],
    profileId: string,
  ): Promise<Target> {
    if (target === null) return null;
    if ('newPlateName' in target) {
      const name = target.newPlateName.trim();
      return name === '' ? null : { newPlateName: name };
    }
    const plate = await this.#deps.plates.get(target.plateId);
    if (plate === null || plate.archived || plate.printerProfileId !== profileId) {
      return null;
    }
    return { plate: { id: plate.id, name: plate.name } };
  }

  /**
   * Makes a new plate and its version 1 from a send that named it (OrcaSlicer plugin design, "A new
   * plate from the slicer"): only when every object is named like exactly one part and was not
   * confirmed as another, every slot finds exactly one filament profile of the profile by name, and
   * no active plate of the profile has the name. The plate gets no tags and no product is made. Null otherwise,
   * and the upload waits.
   */
  async #newPlate(
    upload: PlateUpload,
    analysis: GcodeAnalysis,
    profileId: string,
    name: string,
    plates: Array<{ name: string; printerProfileId: string; archived: boolean }>,
  ): Promise<{ plateId: string; version: StoredPlateVersion } | null> {
    if (plates.some((p) => !p.archived && p.printerProfileId === profileId && same(p.name, name))) {
      return null;
    }
    if (analysis.objects.length === 0 || analysis.slots.length === 0) return null;
    const parts = await this.#deps.parts.list({ archived: false });
    const objectMap = proposeObjectMap(
      analysis.objects.map((object) => object.name),
      namedParts(parts),
      null,
    );
    const nameOf = new Map(parts.map((part) => [part.id, part.name]));
    const resolves = objectMap.every((entry) => {
      if (entry.partId === null) return entry.newPartName === null;
      const partName = nameOf.get(entry.partId) ?? '';
      return parts.filter((part) => same(part.name, partName)).length === 1;
    });
    const agrees = objectMap.every(
      (entry, i) => entry.partId === (upload.proposal.objectMap[i]?.partId ?? null),
    );
    if (!resolves || !agrees || objectMap.every((entry) => entry.partId === null)) return null;
    // The base name of an object named by a number is the number; it copies the part above it.
    if (objectMap.some((entry) => entry.partId === null && objectBaseName(entry.object) === '')) {
      return null;
    }
    const slots = await this.#slotsByName(analysis, profileId);
    if (slots === null) return null;
    try {
      const version = await this.confirm(
        upload.id,
        {
          profileId,
          plate: { name, requiredTags: [] },
          objects: objectMap.map((entry) => ({ object: entry.object, partId: entry.partId })),
          slots,
          durationS: analysis.printTimeS,
          bedTempC: analysis.slots[0]?.firstLayerBedC ?? null,
        },
        null,
      );
      const plateId = (await this.#deps.plates.version(version.id))?.plateId;
      if (plateId === undefined) throw new Error('A version made from a send has no plate');
      return { plateId, version };
    } catch (error) {
      if (error instanceof CatalogRuleError || error instanceof UploadInputError) return null;
      throw error;
    }
  }

  /**
   * Makes a new service plate and its version 1 from a send that named it (plain printing 9.2): every
   * object is "not a part", and every slot finds exactly one filament profile of the profile by name.
   * Null when a slot does not or an active plate of the profile has the name; the upload then waits.
   */
  async #newServicePlate(
    upload: PlateUpload,
    analysis: GcodeAnalysis,
    profileId: string,
    name: string,
    plates: Array<{ name: string; printerProfileId: string; archived: boolean }>,
  ): Promise<{ plateId: string; version: StoredPlateVersion } | null> {
    if (plates.some((p) => !p.archived && p.printerProfileId === profileId && same(p.name, name))) {
      return null;
    }
    const slots = await this.#slotsByName(analysis, profileId);
    if (slots === null) return null;
    try {
      const version = await this.confirm(
        upload.id,
        {
          profileId,
          plate: { name, requiredTags: [] },
          objects: analysis.objects.map((object) => ({ object: object.name, partId: null })),
          slots,
          durationS: analysis.printTimeS,
          bedTempC: analysis.slots[0]?.firstLayerBedC ?? null,
          service: true,
        },
        null,
      );
      const plateId = (await this.#deps.plates.version(version.id))?.plateId;
      if (plateId === undefined) throw new Error('A version made from a send has no plate');
      return { plateId, version };
    } catch (error) {
      if (error instanceof CatalogRuleError || error instanceof UploadInputError) return null;
      throw error;
    }
  }

  /**
   * The file's slots, each with the one filament profile of the printer profile that has its name;
   * null when a slot finds none or several, or the file has no slots.
   */
  async #slotsByName(
    analysis: GcodeAnalysis,
    profileId: string,
  ): Promise<ConfirmInput['slots'] | null> {
    if (analysis.slots.length === 0) return null;
    const filaments = await this.#deps.colours.listProfiles({ printerProfileId: profileId });
    const slots: ConfirmInput['slots'] = [];
    for (const slot of analysis.slots) {
      const named = filaments.filter(
        (profile) => slot.profileName !== null && same(profile.name, slot.profileName),
      );
      const only = named.length === 1 ? named[0] : undefined;
      if (only === undefined) return null;
      slots.push({
        slot: slot.slot,
        filamentProfileId: only.id,
        grams: slot.grams ?? 0,
        feed: slot.feed,
      });
    }
    return slots;
  }

  /**
   * Makes a waiting upload one-off (plain printing 2.1): it keeps its file and reading, no plate
   * version comes of it, and its waiting notice closes. The same bytes kept as a one-off file for
   * its profile already stay that one file, with its runs: the new upload is discarded and the kept
   * one answered. One that is decided already throws `UploadStateError`.
   */
  async makeOneOff(uploadId: string, by: string | null): Promise<PlateUpload> {
    const { uploads } = this.#deps;
    const waiting = await uploads.get(uploadId);
    if (waiting?.state === 'waiting') {
      const kept = await uploads.findOneOffBySha(waiting.sha256, waiting.proposal.profileId);
      if (kept !== null) {
        await this.discard(uploadId, by);
        return kept;
      }
    }
    const upload = await uploads.makeOneOff(uploadId, by);
    await this.#decided(uploadId);
    return upload;
  }

  /**
   * Tells the people who start prints and see notifications, and the sender, that a one-off file
   * waits for someone to pick a printer (plain printing 4.5): `one_off_waiting`, about the farm. It
   * closes once the file is linked or discarded, or starts printing. An upload that is not one-off
   * throws `UploadStateError`, and one that does not exist `UploadNotFoundError`.
   */
  async oneOffWaiting(uploadId: string): Promise<void> {
    const upload = await this.#deps.uploads.get(uploadId);
    if (upload === null) throw new UploadNotFoundError(uploadId);
    if (upload.state !== 'one_off') throw new UploadStateError(upload.state);
    const starters = (await this.#deps.accounts.listUsers())
      .filter(
        (user) =>
          user.permissions.includes('prints.start') &&
          user.permissions.includes('notifications.view'),
      )
      .map((user) => user.id);
    const sender = upload.sentBy;
    const recipientIds = [...new Set([...starters, ...(sender === null ? [] : [sender])])];
    await this.#deps.farm.announce(
      'one_off_waiting',
      null,
      { recipientIds, toGroupChats: false },
      { upload: this.#notice(upload, null), actorId: sender },
    );
  }

  /**
   * Discards the one-off files the farm no longer keeps (plain printing 7): with `oneOffKeepDays`
   * N above 0, those whose last run ended N days ago, or that arrived N days ago and never printed,
   * and never one with an open run. Each goes as a person's discard goes, by nobody, so its stored
   * file is let go with the usual grace and its runs keep their history. Answers how many went.
   */
  async removeExpiredOneOffs(): Promise<number> {
    const { oneOffKeepDays } = effectiveSettings(await this.#deps.settings.farm(), {});
    if (oneOffKeepDays <= 0) return 0;
    const now = this.#deps.clock.now();
    let removed = 0;
    for (const item of await this.#deps.uploads.listOneOff()) {
      const removeAt = oneOffRemoveAt({
        keepDays: oneOffKeepDays,
        arrivedAt: item.upload.createdAt,
        lastRunEndedAt: item.lastRun?.endedAt ?? null,
        openRun: item.openRun !== null,
      });
      if (removeAt === null || removeAt > now) continue;
      try {
        await this.discard(item.upload.id, null);
        removed += 1;
      } catch (error) {
        // A person linked, discarded or started it meanwhile; it is theirs now.
        if (!(error instanceof UploadStateError)) throw error;
      }
    }
    return removed;
  }

  /** Discards a waiting or one-off upload; its file goes once nothing else uses it. */
  async discard(uploadId: string, by: string | null): Promise<void> {
    const upload = await this.#deps.uploads.get(uploadId);
    if (upload === null) throw new UploadNotFoundError(uploadId);
    await this.#deps.uploads.markDiscarded(uploadId, by);
    await this.#decided(uploadId);
  }

  /**
   * Someone who confirms files has looked at a plate's versions, so the notices of versions made by
   * themselves for it close. Nothing in M2b says when such a notice is done with; looking at the
   * plate is the act it asks for.
   */
  async versionsSeen(plateId: string): Promise<void> {
    await this.#deps.farm
      .closeAbout('plate_version_added', null, 'version_seen', (n) => n.upload?.plateId === plateId)
      .catch((error: unknown) => this.#deps.onHookError?.(error, 'closeAbout'));
  }

  /**
   * Closes the upload's waiting notice, or the notice that its one-off file waits to be printed,
   * and tells how many uploads still wait.
   */
  async #decided(uploadId: string): Promise<void> {
    for (const kind of ['upload_waiting', 'one_off_waiting'] as const) {
      await this.#deps.farm
        .closeAbout(kind, null, 'upload_decided', (n) => n.upload?.uploadId === uploadId)
        .catch((error: unknown) => this.#deps.onHookError?.(error, 'closeAbout'));
    }
    await this.#announceWaiting();
  }

  async #analyse(file: StoredFile): Promise<GcodeAnalysis> {
    return readStoredGcode(this.#deps.files, file);
  }

  /** Every printer profile with its model's name, vendor and name, and source key. */
  async #candidates(): Promise<ProfileCandidate[]> {
    const [models, profiles] = await Promise.all([
      this.#deps.models.listModels(),
      this.#deps.models.listProfiles(),
    ]);
    const byId = new Map(models.map((model) => [model.id, model]));
    return profiles.flatMap((profile) => {
      const model = byId.get(profile.modelId);
      if (model === undefined) return [];
      return [
        {
          id: profile.id,
          name: profile.name,
          modelName: model.name,
          modelKeys: [
            model.name,
            `${model.vendor} ${model.name}`,
            ...(model.source === null ? [] : [model.source.key]),
            ...modeModelNames(model, profile),
          ],
          variant: profile.variant,
          nozzleDiametersMm: profile.nozzleDiameters,
          mode: profile.mode,
        },
      ];
    });
  }

  /**
   * Creates the filament profiles the file names that the printer profile lacks (M2b spec 2.2); a
   * name the profile has with another material is left as it is.
   */
  async #createFilamentProfiles(analysis: GcodeAnalysis, printerProfileId: string): Promise<void> {
    for (const slot of analysis.slots) {
      if (slot.profileName === null || slot.material === null) continue;
      try {
        await this.#deps.colours.createProfile({
          name: slot.profileName,
          printerProfileId,
          material: slot.material,
        });
      } catch (error) {
        if (!(error instanceof CatalogRuleError)) throw error;
      }
    }
  }

  /** The newest version as matching compares a re-slice with it: object names, slot profiles and feeds. */
  async #newest(version: StoredPlateVersion, objects: string[]): Promise<NewestVersion> {
    const names = new Map(
      (await this.#deps.colours.listProfiles()).map((profile) => [profile.id, profile.name]),
    );
    return {
      objects,
      slots: version.slots.map((slot) => ({
        profileName: names.get(slot.filamentProfileId) ?? '',
        feed: slot.feed,
      })),
    };
  }

  /** Stores the file's thumbnail as a picture; null when it has none or it is not one. */
  async #storeThumbnail(analysis: GcodeAnalysis): Promise<string | null> {
    if (analysis.thumbnail === null) return null;
    try {
      const stored = await this.#deps.files.put(
        Readable.from([Buffer.from(analysis.thumbnail.bytes)]),
        IMAGE_KIND,
      );
      return stored.sha256;
    } catch (error) {
      if (error instanceof FileStorageError) return null;
      throw error;
    }
  }

  /**
   * Records the marked copy of the original (12.4bm): its hash, with the bytes made from the
   * original by the marker whenever a printer gets them.
   */
  async #mark(original: StoredFile, versionId: string): Promise<StoredFile> {
    return this.#deps.files.build(
      original,
      { recipe: MARKED_COPY_RECIPE, argument: versionId },
      GCODE_KIND,
      { maxBytes: original.sizeBytes + 4096 },
    );
  }

  #notice(upload: PlateUpload, plateName: string | null): UploadNotice {
    return {
      uploadId: upload.id,
      fileName: upload.originalName,
      plateId: upload.proposal.plateId,
      plateName,
      versionNumber: null,
      slicer: upload.analysis.slicer.name,
      reasons: upload.reasons,
      mismatch: upload.proposal.mismatch,
      printRequested: upload.printRequested,
    };
  }

  async #tellVersionAdded(versionId: string): Promise<void> {
    await this.#deps
      .versionAdded?.(versionId)
      .catch((error: unknown) => this.#deps.onHookError?.(error, 'versionAdded'));
  }

  /** Tells the people who confirm uploads, and the sender, about a file (M2b spec 9). */
  async #tell(
    kind: 'upload_waiting' | 'plate_version_added',
    sender: string | null,
    upload: UploadNotice,
  ) {
    const confirmers = (await this.#deps.accounts.listUsers())
      .filter((user) => user.permissions.includes('files.confirm'))
      .map((user) => user.id);
    const recipientIds = [...new Set([...confirmers, ...(sender === null ? [] : [sender])])];
    await this.#deps.farm.announce(kind, null, { recipientIds, toGroupChats: false }, { upload });
  }

  async #announceWaiting(): Promise<void> {
    const waiting = await this.#deps.uploads.waitingCount();
    await callSafely(this.#deps.hooks.uploadChanged, { waiting }, (error, tap) =>
      this.#deps.onHookError?.(error, tap),
    );
  }
}

/**
 * The model names a file sliced with a copy or mirror profile may give (IDEX spec 4.7): the slicer's
 * own name of the mode model, kept in the profile's source reference when the import folded it, and
 * the model's name with " COPY MODE" or " MIRROR MODE", with and without the vendor.
 */
function modeModelNames(
  model: Pick<PrinterModelRecord, 'vendor' | 'name'>,
  profile: Pick<PrinterProfileRecord, 'mode' | 'source'>,
): string[] {
  if (profile.mode === 'single') return [];
  const named = `${model.name} ${profile.mode.toUpperCase()} MODE`;
  const kept = profile.source?.ref.model ?? null;
  const names = [named, ...(kept === null || kept === named ? [] : [kept])];
  return names.flatMap((name) => [name, `${model.vendor} ${name}`]);
}
