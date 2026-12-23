import type { SlotFeed } from '../printing/gcode-read.ts';
import type { FileRepeat } from '../printing/repeat.ts';
import type { Part } from './model.ts';

/** A filament slot of a plate version as the file numbers it (spec 2.5). */
export interface VersionSlot {
  slot: number;
  /** One of the plate's printer profile's filament profiles. */
  filamentProfileId: string;
  grams: number;
  /** How the slot reaches the nozzle: a tool of its own, a change at a pause or a unit (M2b 2.2). */
  feed: SlotFeed;
  /** The nozzle temperature the file gives the filament, in °C; null when it does not say. */
  nozzleC: number | null;
  /** The density the slicer counted `grams` with, g/cm³; left out when the farm does not know it. */
  slicerDensity?: number;
}

/** Which slot prints one colour (role) of a part the version yields: its only link to colour. */
export interface RoleSlot {
  partId: string;
  roleId: string;
  slot: number;
}

/** One immutable version of a plate (spec 2.5). It has no colour. */
export interface PlateVersion {
  id: string;
  number: number;
  createdAt: Date;
  /** The print time the slicer gives, in seconds; null when unknown. */
  durationS: number | null;
  /**
   * The print time from the version's finished prints: the median of the last five complete runs
   * that skipped no object, in seconds. Null or absent without such a run; the slicer's time is
   * used then.
   */
  historyS?: number | null;
  bedTempC: number | null;
  /** How many of each part one print gives, by part id. */
  yields: Record<string, number>;
  slots: VersionSlot[];
  roles: RoleSlot[];
  /**
   * How its file prints the plate several times; null or absent when it prints it once. The times,
   * grams and yields of a version are always those of one pass (repeated G-code design 5.1).
   */
  repeat?: FileRepeat | null;
  /** Whether the version has its sliced file; one without never prints. */
  hasFile: boolean;
}

/**
 * The print time the farm counts with for a version (main design 4.2.4): the one from its finished
 * prints when it has one, else the slicer's; null with neither.
 */
export function versionPrintS(
  version: Pick<PlateVersion, 'durationS' | 'historyS'>,
): number | null {
  return version.historyS ?? version.durationS;
}

/** A plate: a sliced file's name, the printer profile it was sliced for and its required tags. */
export interface Plate {
  id: string;
  name: string;
  printerProfileId: string;
  requiredTags: string[];
  archived: boolean;
  /** The version a person marked as current; null while the newest printable version is. */
  chosenVersionId: string | null;
  /**
   * A service plate, such as a bed-cleaning print, yields no parts and the scheduler never picks it
   * (plain printing 9.1). Fixed when the plate is made.
   */
  service: boolean;
  /**
   * A person said that the plate's code takes the parts off the bed (repeated G-code design 5.3); it
   * counts only while the version's file has a loop (`clearsPlate`).
   */
  clearsItself: boolean;
}

export type VersionProblem =
  | 'ok'
  | 'role_unmapped'
  | 'unknown_slot'
  | 'no_yields'
  | 'service_yields'
  | 'foreign_profile';

/** The role map that fills itself: one slot, and every yielded part has one role (spec 2.5). */
export function autoRoleMap(slots: VersionSlot[], parts: Part[]): RoleSlot[] | null {
  const only = slots.length === 1 ? slots[0] : undefined;
  if (only === undefined || parts.some((part) => part.roles.length !== 1)) return null;
  return parts.flatMap((part) =>
    part.roles.map((role) => ({ partId: part.id, roleId: role.id, slot: only.slot })),
  );
}

/**
 * The previous version's map for a new version with the same number of slots, while every role it
 * names still exists; null otherwise (spec 2.5).
 */
export function copyRoleMap(
  previous: PlateVersion,
  slots: VersionSlot[],
  parts: Part[],
): RoleSlot[] | null {
  if (previous.slots.length !== slots.length) return null;
  const roles = new Set(parts.flatMap((part) => part.roles.map((role) => role.id)));
  if (!previous.roles.every((entry) => roles.has(entry.roleId))) return null;
  return previous.roles.map((entry) => ({ ...entry }));
}

/** The roles of the parts a version yields that its map leaves without a slot (plan R19). */
export function unmappedRoles(
  version: Pick<PlateVersion, 'yields' | 'roles'>,
  parts: Part[],
): Array<{ partId: string; roleId: string }> {
  const mapped = new Set(version.roles.map((entry) => entry.roleId));
  return parts
    .filter((part) => (version.yields[part.id] ?? 0) > 0)
    .flatMap((part) =>
      part.roles
        .filter((role) => !mapped.has(role.id))
        .map((role) => ({ partId: part.id, roleId: role.id })),
    );
}

/**
 * Whether a new version may be stored: it yields something, or yields nothing on a service plate
 * (plain printing 9.1) and nothing else; its slots use filament profiles of the plate's printer
 * profile (plan R30), its map points at its own slots and maps every role of every part it yields.
 */
export function validateVersion(
  version: Pick<PlateVersion, 'yields' | 'slots' | 'roles'>,
  parts: Part[],
  profiles: Array<{ id: string; printerProfileId: string }>,
  printerProfileId: string,
  service: boolean,
): VersionProblem {
  const yielding = Object.values(version.yields).some((count) => count > 0);
  if (service && yielding) return 'service_yields';
  if (!service && !yielding) return 'no_yields';
  const owners = new Map(profiles.map((profile) => [profile.id, profile.printerProfileId]));
  if (version.slots.some((slot) => owners.get(slot.filamentProfileId) !== printerProfileId)) {
    return 'foreign_profile';
  }
  const slots = new Set(version.slots.map((slot) => slot.slot));
  if (version.roles.some((entry) => !slots.has(entry.slot))) return 'unknown_slot';
  if (unmappedRoles(version, parts).length > 0) return 'role_unmapped';
  return 'ok';
}

/** The newest version that can print: it has its file, a print time and a bed temperature. */
export function printableVersion<V extends PlateVersion>(versions: V[]): V | null {
  return (
    versions
      .filter((v) => v.hasFile && v.durationS !== null && v.bedTempC !== null)
      .sort((a, b) => b.number - a.number)[0] ?? null
  );
}

/**
 * The version new work prints (plate current version spec 4.1): the one a person chose while it is
 * among `versions` and printable, else the newest printable one; null when none can print.
 */
export function currentVersion<V extends PlateVersion>(
  plate: Pick<Plate, 'chosenVersionId'>,
  versions: V[],
): V | null {
  const printable = versions.filter(
    (v) => v.hasFile && v.durationS !== null && v.bedTempC !== null,
  );
  const chosen = printable.find((v) => v.id === plate.chosenVersionId);
  return chosen ?? printableVersion(printable);
}

/** Whether two versions yield the same parts, whatever the counts (a queue row's rule). */
export function sameParts(
  a: Pick<PlateVersion, 'yields'>,
  b: Pick<PlateVersion, 'yields'>,
): boolean {
  const parts = (version: Pick<PlateVersion, 'yields'>) =>
    Object.entries(version.yields)
      .filter(([, count]) => count > 0)
      .map(([partId]) => partId)
      .sort()
      .join(',');
  return parts(a) === parts(b);
}
