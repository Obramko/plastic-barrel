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

/** What an upload's analysis keeps: the thumbnail's bytes are a stored image of their own. */
export type UploadAnalysis = Omit<GcodeAnalysis, 'thumbnail'> & {
  thumbnail: Omit<NonNullable<GcodeAnalysis['thumbnail']>, 'bytes'> | null;
};

/** What the manager proposes for an upload (M2b spec 2.3, 2.4). */
export interface UploadProposal {
  profileId: string | null;
  /** The plate the file belongs to, or null for a new plate named `newPlateName`. */
  plateId: string | null;
  newPlateName: string;
  /** One entry per object, in file order: its part, or null with a name for a new part or "not a part". */
  objectMap: Array<{ object: string; partId: string | null; newPartName: string | null }>;
  mismatch: { slicedFor: string; sentThrough: string } | null;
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
 * Whether a file was sliced for this profile (M2b spec 2.3): the slicer's printer settings carry
 * the profile's name, or the model is the profile's (by name or source key) with a matching variant
 * and nozzle where both say.
 */
function fits(analysis: Pick<GcodeAnalysis, 'printer'>, profile: ProfileCandidate): boolean {
  const { settingsId, model, variant, nozzleDiametersMm } = analysis.printer;
  if (settingsId !== null && same(settingsId, profile.name)) return true;
  if (model === null || !profile.modelKeys.some((key) => same(key, model))) return false;
  if (variant !== null && profile.variant !== null && !same(variant, profile.variant)) return false;
  if (nozzleDiametersMm.length > 0 && profile.nozzleDiametersMm.length > 0) {
    return nozzleDiametersMm.every((nozzle) =>
      profile.nozzleDiametersMm.some((own) => Math.abs(own - nozzle) < 1e-6),
    );
  }
  return true;
}

/**
 * Whether a file says it was sliced for another printer than this profile (M2b spec 2.3): a model,
 * a variant or a nozzle that is not the profile's. A preset name of the slicer's own, with no model,
 * says nothing about the printer by itself.
 */
function conflicts(analysis: Pick<GcodeAnalysis, 'printer'>, profile: ProfileCandidate): boolean {
  const { settingsId, model, variant, nozzleDiametersMm } = analysis.printer;
  if (settingsId !== null && same(settingsId, profile.name)) return false;
  if (model !== null && !profile.modelKeys.some((key) => same(key, model))) return true;
  if (variant !== null && profile.variant !== null && !same(variant, profile.variant)) return true;
  return (
    nozzleDiametersMm.length > 0 &&
    profile.nozzleDiametersMm.length > 0 &&
    !nozzleDiametersMm.every((nozzle) =>
      profile.nozzleDiametersMm.some((own) => Math.abs(own - nozzle) < 1e-6),
    )
  );
}

/** How a file names its printer to a person: its printer settings, else model and variant. */
function slicedFor(analysis: Pick<GcodeAnalysis, 'printer'>): string {
  const { settingsId, model, variant } = analysis.printer;
  return settingsId ?? [model, variant].filter((part) => part !== null).join(' ');
}

/**
 * The printer profile of an upload (M2b spec 2.3). Through a slicer endpoint it is the endpoint's,
 * with a mismatch when the file names a printer that profile is not; otherwise the one profile the
 * file fits, or null when none or several do.
 */
export function matchProfile(
  analysis: Pick<GcodeAnalysis, 'printer'>,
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

/** The active plate of the profile with this name, trimmed and in any case; null without one. */
export function matchPlate(
  baseName: string,
  plates: Array<{ id: string; name: string; printerProfileId: string; archived: boolean }>,
  profileId: string | null,
): string | null {
  if (profileId === null) return null;
  return (
    plates.find(
      (plate) =>
        !plate.archived && plate.printerProfileId === profileId && same(plate.name, baseName),
    )?.id ?? null
  );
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

/** Objects that print no part: a purge or wipe tower, a prime line. */
const NOT_A_PART = /\b(purge|wipe|prime)\b/i;

/**
 * The part each object prints (M2b spec 2.4): the previous version's part for the same object
 * name first, then the part named like the object without its number, else nothing with the name
 * a new part would get. A purge or wipe tower is no part.
 */
export function proposeObjectMap(
  objects: string[],
  parts: Array<{ id: string; name: string }>,
  previous: Array<{ name: string; partId: string | null }> | null,
): UploadProposal['objectMap'] {
  return objects.map((object) => {
    const before = previous?.find((entry) => entry.name === object);
    if (before !== undefined) return { object, partId: before.partId, newPartName: null };
    const base = objectBaseName(object);
    const part = parts.find((candidate) => same(candidate.name, base));
    if (part !== undefined) return { object, partId: part.id, newPartName: null };
    if (NOT_A_PART.test(base) || base === '') return { object, partId: null, newPartName: null };
    return { object, partId: null, newPartName: base.charAt(0).toUpperCase() + base.slice(1) };
  });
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
