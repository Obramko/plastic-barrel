import type { ProfileMode } from '../catalog.ts';
import type { GcodeAnalysis, SlotFeed } from './gcode-read.ts';
import { objectNameKey } from './slicer-project.ts';

/** Why an upload waits for a person (M2b spec 2.4). */
export type UploadReason =
  | 'new_plate'
  | 'profile_mismatch'
  | 'changed_objects'
  | 'changed_slots'
  | 'unknown_slicer';

/** Where an upload came from (M2b spec 2.1). */
export type UploadSource = 'browser' | 'api' | 'slicer' | 'printer';

/**
 * What an upload's analysis keeps: the thumbnail's bytes are a stored image of their own. `settings`
 * stays while the upload waits and goes when it is decided; an upload stored before the settings were
 * read lacks it. One stored before loops were read lacks `repeat`.
 */
export type UploadAnalysis = Omit<GcodeAnalysis, 'thumbnail' | 'settings' | 'repeat'> & {
  thumbnail: Omit<NonNullable<GcodeAnalysis['thumbnail']>, 'bytes'> | null;
  settings?: GcodeAnalysis['settings'];
  repeat?: GcodeAnalysis['repeat'];
};

/** What the manager proposes for an upload (M2b spec 2.3, 2.4). */
export interface UploadProposal {
  profileId: string | null;
  /** The plate the file belongs to, or null for a new plate named `newPlateName`. */
  plateId: string | null;
  newPlateName: string;
  /** One entry per object, in file order: its part, or null with a name for a new part or "not a part". */
  objectMap: Array<{ object: string; partId: string | null; newPartName: string | null }>;
  mismatch: {
    slicedFor: string;
    sentThrough: string;
    /** The printer the file was imported from; absent for a file that came any other way. */
    takenFrom?: string;
  } | null;
}

/** The analysis without the thumbnail's bytes, as an upload stores it. */
export function uploadAnalysis(analysis: GcodeAnalysis): UploadAnalysis {
  const { thumbnail, ...rest } = analysis;
  return {
    ...rest,
    thumbnail:
      thumbnail === null
        ? null
        : { width: thumbnail.width, height: thumbnail.height, mediaType: thumbnail.mediaType },
  };
}

/** A printer profile as matching sees it: its model's name and source key, variant and nozzles. */
export interface ProfileCandidate {
  id: string;
  name: string;
  modelName: string;
  modelKeys: string[];
  variant: string | null;
  nozzleDiametersMm: number[];
  /** Left out: single. */
  mode?: ProfileMode;
}

/** What matching reads of a file: the printer it names and the mode it sets. */
type PrinterReading = Pick<GcodeAnalysis, 'printer'> & {
  idexMode?: GcodeAnalysis['idexMode'];
};

/** Whether the file sets another printer mode than the profile's (IDEX spec 5.3). */
function modeDiffers(analysis: PrinterReading, profile: ProfileCandidate): boolean {
  return (analysis.idexMode ?? 'single') !== (profile.mode ?? 'single');
}

/** The newest version of a plate as matching compares a re-slice with it. */
export interface NewestVersion {
  objects: string[];
  slots: Array<{ profileName: string; feed: SlotFeed }>;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The file name without `.gcode` and without a version suffix such as " v12", "_v12" or "-v12". */
export function plateBaseName(fileName: string): string {
  return fileName
    .replace(/\.gcode$/i, '')
    .replace(/[ _-]v\d+$/i, '')
    .trim();
}

/** Whether the file names any printer at all. */
function namesPrinter(analysis: Pick<GcodeAnalysis, 'printer'>): boolean {
  return analysis.printer.settingsId !== null || analysis.printer.model !== null;
}

/**
 * Whether the file's nozzles, or else its variant, disagree with the profile's. A slicer preset
 * made from another one keeps that one's variant ("0.4") after its nozzle is changed to 0.6, so a
 * variant counts only when the file names no nozzle.
 */
function nozzleDiffers(
  analysis: Pick<GcodeAnalysis, 'printer'>,
  profile: ProfileCandidate,
): boolean {
  const { variant, nozzleDiametersMm } = analysis.printer;
  if (nozzleDiametersMm.length > 0) {
    return (
      profile.nozzleDiametersMm.length > 0 &&
      !nozzleDiametersMm.every((nozzle) =>
        profile.nozzleDiametersMm.some((own) => Math.abs(own - nozzle) < 1e-6),
      )
    );
  }
  return variant !== null && profile.variant !== null && !same(variant, profile.variant);
}

/**
 * Whether a file was sliced for this profile (M2b spec 2.3): the slicer's printer settings carry
 * the profile's name, or the model is the profile's (by name or source key) with the profile's
 * nozzle, or its variant when the file names no nozzle; and the file sets the profile's mode.
 */
function fits(analysis: PrinterReading, profile: ProfileCandidate): boolean {
  if (modeDiffers(analysis, profile)) return false;
  const { settingsId, model } = analysis.printer;
  if (settingsId !== null && same(settingsId, profile.name)) return true;
  if (model === null || !profile.modelKeys.some((key) => same(key, model))) return false;
  return !nozzleDiffers(analysis, profile);
}

/**
 * Whether a file says it was sliced for another printer than this profile (M2b spec 2.3): a model,
 * a variant, a nozzle or a printer mode that is not the profile's. A preset name of the slicer's own, with no model,
 * says nothing about the printer by itself.
 */
function conflicts(analysis: PrinterReading, profile: ProfileCandidate): boolean {
  if (modeDiffers(analysis, profile)) return true;
  const { settingsId, model } = analysis.printer;
  if (settingsId !== null && same(settingsId, profile.name)) return false;
  if (model !== null && !profile.modelKeys.some((key) => same(key, model))) return true;
  return nozzleDiffers(analysis, profile);
}

/**
 * How a file names its printer to a person: the model with its nozzle ("Cat Tower 0.6 mm"), or
 * its variant without one; the slicer preset's own name only when the file names no model, since
 * a person may call a preset anything.
 */
function slicedFor(analysis: Pick<GcodeAnalysis, 'printer'>): string {
  const { settingsId, model, variant, nozzleDiametersMm } = analysis.printer;
  if (model === null) return settingsId ?? variant ?? '';
  if (nozzleDiametersMm.length > 0)
    return `${model} ${[...new Set(nozzleDiametersMm)].join(' + ')} mm`;
  return variant === null ? model : `${model} ${variant}`;
}

/**
 * The printer profile of an upload (M2b spec 2.3). Through a slicer endpoint it is the endpoint's,
 * with a mismatch when the file names a printer that profile is not; otherwise the one profile the
 * file fits, or null when none or several do.
 */
export function matchProfile(
  analysis: PrinterReading,
  profiles: ProfileCandidate[],
  endpointProfileId: string | null,
): { profileId: string | null; mismatch: UploadProposal['mismatch'] } {
  if (endpointProfileId !== null) {
    const endpoint = profiles.find((profile) => profile.id === endpointProfileId);
    const mismatch =
      endpoint !== undefined && conflicts(analysis, endpoint)
        ? { slicedFor: slicedFor(analysis), sentThrough: endpoint.name }
        : null;
    return { profileId: endpointProfileId, mismatch };
  }
  const fitting = namesPrinter(analysis)
    ? profiles.filter((profile) => fits(analysis, profile))
    : [];
  return { profileId: fitting.length === 1 ? (fitting[0]?.id ?? null) : null, mismatch: null };
}

/**
 * An object's name as a part would be called: without a file extension, PrusaSlicer's
 * `_id_0_copy_0`, a trailing number (`handle_1`, `handle-2`, `handle 3`) and underscores.
 */
export function objectBaseName(object: string): string {
  return object
    .replace(/\.(stl|3mf|obj|step|stp)/gi, '')
    .replace(/_id_\d+_copy_\d+$/i, '')
    .replace(/[ _-]\d+$/, '')
    .replace(/_/g, ' ')
    .trim();
}

/** An object of a plate's version and the part a person confirmed it as; null is "not a part". */
export interface ConfirmedObject {
  name: string;
  partId: string | null;
}

/** The instance a slicer adds to an object's name, which is no part of the name itself. */
const INSTANCE = /_id_\d+_copy_\d+$/i;

/**
 * Whether the slicer numbered the instances of an object apart, so that a number at the end of the
 * name before that is the name's own.
 */
export const isNumberedApart = (object: string): boolean => INSTANCE.test(object);

/** An object's name as its model file had it: without the instance the slicer added. */
export function objectOwnName(object: string): string {
  return object.replace(INSTANCE, '').trim();
}

/** An object's own name, for comparing: without extension and instance, a number at its end kept. */
function objectKey(object: string): string {
  return object
    .replace(/\.(stl|3mf|obj|step|stp)/gi, '')
    .replace(INSTANCE, '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * The name a numbered copy shares with its siblings, or null when the number belongs to the name: a
 * slicer that numbers instances apart (`clip-8_id_0_copy_0`) wrote the 8 for a clip of its own.
 */
function copyKey(object: string): string | null {
  return INSTANCE.test(object) ? null : objectBaseName(object).toLowerCase();
}

/** An object named only by a number: a copy of the object above it, whose name says nothing. */
const isBareNumber = (key: string) => /^\d*$/.test(key);

/**
 * Which part each object name was confirmed as; null is "not a part". A name that was confirmed as
 * different parts is left out, since a guess would count the wrong one.
 */
export interface KnownObjects {
  names: ReadonlyMap<string, string | null>;
  /** By the name without a copy number, from objects whose number can only be a copy's. */
  copies: ReadonlyMap<string, string | null>;
}

const NOTHING_KNOWN: KnownObjects = { names: new Map(), copies: new Map() };

/**
 * What the farm knows of object names from the versions its plates have now, one list of objects per
 * version, so a version that corrected an earlier one is what counts. `parts` are the active parts:
 * an object of an archived one is unknown. An object that is a part on one plate and "not a part" on
 * another, such as a trial print's, is the part. `aliases` are other names objects had in slicer
 * projects; they count where no version says anything of the name.
 */
export function knownObjects(
  versions: Iterable<readonly ConfirmedObject[]>,
  parts: ReadonlyArray<{ id: string }>,
  aliases: readonly ConfirmedObject[] = [],
): KnownObjects {
  const active = new Set(parts.map((part) => part.id));
  const usable = (partId: string) => active.has(partId);
  const { seen, ...known } = learnObjects(versions, usable);
  // As a slicer that numbers instances apart writes them, so a number in them is their own.
  const spelled = aliases.map(({ name, partId }) => ({
    name: `${name.replace(UNSPOKEN, '_')}_id_0_copy_0`,
    partId,
  }));
  const others = [...learnObjects([spelled], usable).names].filter(([key]) => !seen.has(key));
  return { ...known, names: new Map([...others, ...known.names]) };
}

/** What OrcaSlicer writes as `_` in an object's name. */
const UNSPOKEN = /[ !@#$%^&*()=+[\]{};:",']+/g;

function learnObjects(
  versions: Iterable<readonly ConfirmedObject[]>,
  usable: (partId: string) => boolean,
): KnownObjects & { seen: ReadonlySet<string> } {
  type Seen = Map<string, Set<string | null>>;
  const names: Seen = new Map();
  const copies: Seen = new Map();
  const learn = (into: Seen, key: string | null, partId: string | null) => {
    if (key === null || isBareNumber(key)) return;
    into.set(key, (into.get(key) ?? new Set()).add(partId));
  };
  for (const objects of versions) {
    for (const { name, partId } of objects) {
      if (partId !== null && !usable(partId)) continue;
      const copy = copyKey(name);
      learn(copies, copy, partId);
      // `object_1` may be a handle on one plate and a clip on the next: only its siblings can tell.
      if (copy === null || copy === objectKey(name)) learn(names, objectKey(name), partId);
    }
  }
  // The same name was a part somewhere; one numbered copy of several that is none says nothing.
  for (const seen of names.values()) if (seen.size > 1) seen.delete(null);
  const agreed = (from: Seen) =>
    new Map(
      [...from].flatMap(
        ([key, seen]): Array<[string, string | null]> =>
          seen.size > 1 ? [] : [[key, [...seen][0] ?? null]],
      ),
    );
  return { names: agreed(names), copies: agreed(copies), seen: new Set(names.keys()) };
}

/** The part an object is known as, null for "not a part"; undefined when nothing is known. */
function lookUp(object: string, known: KnownObjects): string | null | undefined {
  const own = known.names.get(objectKey(object));
  if (own !== undefined) return own;
  const copy = copyKey(object);
  return copy === null ? undefined : known.copies.get(copy);
}

/** Objects that print no part: a purge or wipe tower, a prime line. */
const NOT_A_PART = /\b(purge|wipe|prime)\b/i;

/** Whether an object is the slicer's own, such as a purge tower, or has no name to go by. */
function isSlicersOwn(object: string): boolean {
  const base = objectBaseName(object);
  return NOT_A_PART.test(base) || base === '';
}

/** What a file's own project says of an object: its part, or the name for a new one. */
export type GivenObject = { partId: string | null } | { newPartName: string };

/**
 * The part each object prints (M2b spec 2.4): the previous version's part for the same object
 * name first, then what is `given` for it, then the part the object was confirmed as on any plate (`known`), then the part named
 * like the object without its number, else nothing with the name a new part would get. A purge or
 * wipe tower is no part. An object named only by a number is a copy of the object above it, as a
 * slicer numbers them after the first.
 */
export function proposeObjectMap(
  objects: string[],
  parts: Array<{ id: string; name: string }>,
  previous: readonly ConfirmedObject[] | null,
  known: KnownObjects = NOTHING_KNOWN,
  given: ReadonlyMap<string, GivenObject> = new Map(),
): UploadProposal['objectMap'] {
  // The plate's own names, whatever the farm knows of them, in the slicer's other spellings too.
  const own = previous === null ? NOTHING_KNOWN : learnObjects([previous], () => true);
  const proposed: UploadProposal['objectMap'] = [];
  for (const object of objects) {
    const named = given.get(object);
    const before =
      previous?.find((entry) => entry.name === object) ??
      (named !== undefined && 'partId' in named ? named : undefined);
    const newName = named !== undefined && 'newPartName' in named ? named.newPartName : null;
    proposed.push(
      before === undefined
        ? proposeObject(object, parts, [own, known], proposed.at(-1), newName)
        : { object, partId: before.partId, newPartName: null },
    );
  }
  return proposed;
}

function proposeObject(
  object: string,
  parts: Array<{ id: string; name: string }>,
  sources: KnownObjects[],
  above: UploadProposal['objectMap'][number] | undefined,
  newName: string | null,
): UploadProposal['objectMap'][number] {
  const base = objectBaseName(object);
  if (/^\d+$/.test(base) && above !== undefined && !isSlicersOwn(above.object)) {
    return { ...above, object };
  }
  for (const known of sources) {
    const partId = lookUp(object, known);
    if (partId !== undefined) return { object, partId, newPartName: null };
  }
  const whole = isNumberedApart(object)
    ? parts.filter(({ name }) => objectNameKey(name) === objectNameKey(object))
    : [];
  const part =
    (whole.length === 1 ? whole[0] : undefined) ??
    parts.find((candidate) => same(candidate.name, newName ?? base));
  if (part !== undefined) return { object, partId: part.id, newPartName: null };
  if (newName !== null) return { object, partId: null, newPartName: newName };
  if (isSlicersOwn(object)) return { object, partId: null, newPartName: null };
  return { object, partId: null, newPartName: base.charAt(0).toUpperCase() + base.slice(1) };
}

/** An active plate of the file's profile, as matching compares a file with it. */
export interface PlateCandidate {
  id: string;
  name: string;
  /** The name of the file its newest version came from; null without one. */
  lastFile: string | null;
  /** The objects of its current version; empty when that version's file had none. */
  objects: readonly ConfirmedObject[];
  /** How many of each part that version gives. */
  yields: Readonly<Record<string, number>>;
}

/** What a print consists of, one entry per piece, so two prints of the same pieces compare equal. */
type Pieces = string[];

const partPiece = (partId: string) => `part:${partId}`;
const otherPiece = (object: string) => `other:${objectBaseName(object).toLowerCase()}`;
/** A piece the farm knows nothing about; equal to no piece of a plate. */
const UNKNOWN = 'unknown';

function piecesOf(plate: PlateCandidate): Pieces {
  if (plate.objects.length === 0) {
    return Object.entries(plate.yields).flatMap(([partId, count]) =>
      Array<string>(count).fill(partPiece(partId)),
    );
  }
  return plate.objects
    .filter(({ name }) => !isSlicersOwn(name))
    .map(({ name, partId }) => (partId === null ? otherPiece(name) : partPiece(partId)));
}

/** The file's pieces as they would be on this plate: its own names first, then the farm's. */
function piecesOn(
  objects: string[],
  plate: PlateCandidate,
  parts: Array<{ id: string; name: string }>,
  known: KnownObjects,
): Pieces {
  return proposeObjectMap(objects, parts, plate.objects, known)
    .filter(({ object }) => !isSlicersOwn(object))
    .map(({ object, partId, newPartName }) => {
      if (partId !== null) return partPiece(partId);
      return newPartName === null ? otherPiece(object) : UNKNOWN;
    });
}

/** The pieces of `a` that `b` has none left for. */
function without(a: Pieces, b: Pieces): Pieces {
  const left = [...b];
  return a.filter((piece) => {
    const at = left.indexOf(piece);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

/**
 * The plate a file is a re-slice of, among the active plates of its profile, or null for a new one:
 * the plate whose current version gives the same parts in the same counts. One lid and five lids are
 * two plates. The file's name, as the plate's or as that of the file its newest version came from,
 * tells apart plates with the same parts. It also finds a plate that has the same number of pieces
 * when some are the plate's and the farm knows nothing about the rest, such as a renamed object; it
 * never finds one by itself, since many projects arrive under one name such as `print`. Only a file
 * without objects goes by its name alone. Null also when several plates fit: a guess would make a
 * version of the wrong plate. `named` says whether the file's name points at the plate too.
 */
export function matchPlate(
  file: { baseName: string; objects: string[] },
  plates: PlateCandidate[],
  parts: Array<{ id: string; name: string }>,
  known: KnownObjects,
): { plateId: string; named: boolean } | null {
  const byName = plates.filter((plate) => same(plate.name, file.baseName));
  const byFile = plates.filter(
    ({ lastFile }) => lastFile !== null && same(plateBaseName(lastFile), file.baseName),
  );
  const named = byName.length > 0 ? byName : byFile;
  const only = (fitting: PlateCandidate[]) => {
    const [plate] = fitting;
    if (plate === undefined || fitting.length > 1) return null;
    return { plateId: plate.id, named: named.includes(plate) };
  };
  if (file.objects.every(isSlicersOwn)) return only(named);

  const compared = plates.map((plate) => {
    const theirs = piecesOf(plate);
    const mine = piecesOn(file.objects, plate, parts, known);
    return { plate, theirs, mine, rest: without(mine, theirs) };
  });
  const equal = compared
    .filter(({ mine, theirs, rest }) => mine.length === theirs.length && rest.length === 0)
    .map(({ plate }) => plate);
  if (equal.length === 1) return only(equal);
  if (equal.length > 1) return only(equal.filter((plate) => named.includes(plate)));
  return only(
    compared
      .filter(({ plate, mine, theirs, rest }) => {
        if (!named.includes(plate)) return false;
        // Nothing to compare with, such as a plate whose versions were deleted.
        if (theirs.length === 0) return true;
        if (mine.length !== theirs.length || rest.some((piece) => piece !== UNKNOWN)) return false;
        // A version without objects has no names the file's could differ from.
        return rest.length < mine.length || plate.objects.length === 0;
      })
      .map(({ plate }) => plate),
  );
}

/**
 * Whether a file still belongs to the plate its slicer plate was linked to by a person. The link
 * stands unless the farm knows the file's objects as parts and the plate has none of its objects: a
 * project name such as `print` is many projects', and the link of one is found by the next.
 */
export function linkFits(
  objects: string[],
  plate: PlateCandidate,
  parts: Array<{ id: string; name: string }>,
  known: KnownObjects,
): boolean {
  const mine = piecesOn(objects, plate, parts, known);
  const theirs = new Set(piecesOf(plate));
  return (
    !mine.some((piece) => piece.startsWith('part:')) || mine.some((piece) => theirs.has(piece))
  );
}

function sameObjects(analysis: Pick<GcodeAnalysis, 'objects'>, newest: NewestVersion): boolean {
  const mine = analysis.objects.map((object) => object.name).sort();
  const theirs = [...newest.objects].sort();
  return mine.length === theirs.length && mine.every((name, i) => name === theirs[i]);
}

function sameSlots(analysis: Pick<GcodeAnalysis, 'slots'>, newest: NewestVersion): boolean {
  return (
    analysis.slots.length === newest.slots.length &&
    analysis.slots.every((slot, i) => {
      const theirs = newest.slots[i];
      return (
        theirs !== undefined &&
        slot.profileName !== null &&
        slot.profileName === theirs.profileName &&
        slot.feed === theirs.feed
      );
    })
  );
}

/**
 * Whether a re-slice may become the next version without a person (M2b spec 2.4): the slicer is
 * of the family and the file has the newest version's object names, slots, filament profiles and
 * feeds.
 */
export function autoVersionFits(
  analysis: Pick<GcodeAnalysis, 'slicer' | 'objects' | 'slots'>,
  newest: NewestVersion | null,
): boolean {
  return (
    newest !== null &&
    analysis.slicer.family === 'prusa' &&
    sameObjects(analysis, newest) &&
    sameSlots(analysis, newest)
  );
}

/** Why an upload needs a person, in the order the list shows them (M2b spec 2.4). */
export function uploadReasons(input: {
  analysis: Pick<GcodeAnalysis, 'slicer' | 'objects' | 'slots'>;
  proposal: UploadProposal;
  newest: NewestVersion | null;
}): UploadReason[] {
  const { analysis, proposal, newest } = input;
  const reasons: UploadReason[] = [];
  if (proposal.plateId === null) reasons.push('new_plate');
  if (proposal.mismatch !== null) reasons.push('profile_mismatch');
  if (proposal.plateId !== null && newest !== null) {
    if (!sameObjects(analysis, newest)) reasons.push('changed_objects');
    if (!sameSlots(analysis, newest)) reasons.push('changed_slots');
  }
  if (analysis.slicer.family === 'unknown') reasons.push('unknown_slicer');
  return reasons;
}
