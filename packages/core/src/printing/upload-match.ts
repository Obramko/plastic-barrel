import type { ProfileMode } from '../catalog.ts';
import type { GcodeAnalysis, SlotFeed } from './gcode-read.ts';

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
 * read lacks it.
 */
export type UploadAnalysis = Omit<GcodeAnalysis, 'thumbnail' | 'settings'> & {
  thumbnail: Omit<NonNullable<GcodeAnalysis['thumbnail']>, 'bytes'> | null;
  settings?: GcodeAnalysis['settings'];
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
 * The active plate of the profile with this name, trimmed and in any case, or else the one whose
 * newest version came from a file of this name (`lastFiles`, by plate id). Null without one, and
 * when two fit: a guess would make a version of the wrong plate.
 */
export function matchPlate(
  baseName: string,
  plates: Array<{ id: string; name: string; printerProfileId: string; archived: boolean }>,
  profileId: string | null,
  lastFiles: ReadonlyMap<string, string> = new Map(),
): string | null {
  if (profileId === null) return null;
  const active = plates.filter((plate) => !plate.archived && plate.printerProfileId === profileId);
  const named = active.filter((plate) => same(plate.name, baseName));
  if (named.length > 0) return named.length === 1 ? (named[0]?.id ?? null) : null;
  const fromFile = active.filter((plate) => {
    const file = lastFiles.get(plate.id);
    return file !== undefined && same(plateBaseName(file), baseName);
  });
  return fromFile.length === 1 ? (fromFile[0]?.id ?? null) : null;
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

/**
 * Whether two lists name the same objects by their base names, in any order and in any case: a
 * slicer's project calls an object `handle.stl` where its gcode says `handle_1`.
 */
export function sameObjectBases(a: readonly string[], b: readonly string[]): boolean {
  const bases = (names: readonly string[]) =>
    names.map((name) => objectBaseName(name).toLowerCase()).sort();
  const mine = bases(a);
  const theirs = bases(b);
  return mine.length === theirs.length && mine.every((name, i) => name === theirs[i]);
}

/** Objects that print no part: a purge or wipe tower, a prime line. */
const NOT_A_PART = /\b(purge|wipe|prime)\b/i;

/**
 * The part each object prints (M2b spec 2.4): the previous version's part for the same object
 * name first, then the part named like the object without its number, else nothing with the name
 * a new part would get. A purge or wipe tower is no part. An object named only by a number is a
 * copy of the object above it, as a slicer numbers them after the first.
 */
export function proposeObjectMap(
  objects: string[],
  parts: Array<{ id: string; name: string }>,
  previous: Array<{ name: string; partId: string | null }> | null,
): UploadProposal['objectMap'] {
  const proposed: UploadProposal['objectMap'] = [];
  for (const object of objects) {
    proposed.push(proposeObject(object, parts, previous, proposed.at(-1)));
  }
  return proposed;
}

function proposeObject(
  object: string,
  parts: Array<{ id: string; name: string }>,
  previous: Array<{ name: string; partId: string | null }> | null,
  above: UploadProposal['objectMap'][number] | undefined,
): UploadProposal['objectMap'][number] {
  const before = previous?.find((entry) => entry.name === object);
  if (before !== undefined) return { object, partId: before.partId, newPartName: null };
  const base = objectBaseName(object);
  if (/^\d+$/.test(base) && above !== undefined && (above.partId ?? above.newPartName) !== null) {
    return { ...above, object };
  }
  const part = parts.find((candidate) => same(candidate.name, base));
  if (part !== undefined) return { object, partId: part.id, newPartName: null };
  if (NOT_A_PART.test(base) || base === '') return { object, partId: null, newPartName: null };
  return { object, partId: null, newPartName: base.charAt(0).toUpperCase() + base.slice(1) };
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
