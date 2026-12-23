import { type BedGeometry, type BedPoint, describeBed } from '../bed.ts';
import type { ProfileMode } from '../catalog.ts';
import type { PrinterView } from '../hooks.ts';
import { type AxisLimits, sensorReading, strayHeat } from '../printer.ts';
import { neededG } from '../production/filament-need.ts';
import type { FilamentProfile } from '../production/model.ts';
import type { VersionSlot } from '../production/plates.ts';
import { viewsPerHead } from '../tool-spools.ts';
import type { GcodeAnalysis, SlotFeed } from './gcode-read.ts';

export type StartRefusal =
  | 'other_profile'
  | 'bed_too_small'
  | 'too_many_tools'
  | 'no_file'
  /** The version lacks a file, a print time or a bed temperature. */
  | 'not_printable'
  | 'waiting_upload'
  /** A copy or mirror file on a profile of its mode: printing it by hand is not built yet. */
  | 'copy_mode'
  /** The file sets another printer mode than its profile's (IDEX spec 5.3). */
  | 'mode_mismatch'
  /** A one-off file needs filament changes at a pause, which only a plate version plans (plain printing 2.4). */
  | 'one_off_pause_change'
  | 'offline'
  | 'printing'
  | 'paused'
  | 'heating'
  | 'out_of_service'
  | 'start_in_progress';

/** What a person settles first, in the check window of spec 5.4. */
export type StartHurdle =
  | 'needs_check'
  | 'not_cleared'
  | 'restart_waiting'
  | 'filament_change_open'
  | 'no_filament';

export type SpoolWarning =
  | { kind: 'not_linked'; slot: number; filamentId: string; profileId: string }
  | { kind: 'may_run_short'; slot: number; remainingG: number; neededG: number };

function inside(point: BedPoint, polygon: BedPoint[]): boolean {
  const [x, y] = point;
  let crossings = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi = 0, yi = 0] = polygon[i] ?? [];
    const [xj = 0, yj = 0] = polygon[j] ?? [];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) crossings += 1;
  }
  return crossings % 2 === 1;
}

/** Whether a corner or an edge of a polygon counts as on it, as a bed's own edge does. */
function onEdge(point: BedPoint, polygon: BedPoint[]): boolean {
  const [x, y] = point;
  return polygon.some((start, index) => {
    const end = polygon[(index + 1) % polygon.length] ?? start;
    const cross = (end[0] - start[0]) * (y - start[1]) - (end[1] - start[1]) * (x - start[0]);
    const within =
      x >= Math.min(start[0], end[0]) &&
      x <= Math.max(start[0], end[0]) &&
      y >= Math.min(start[1], end[1]) &&
      y <= Math.max(start[1], end[1]);
    return cross === 0 && within;
  });
}

/** Where objects leave a bed: the side of an axis, how far they go and how far the bed does. */
export interface BedOverrun {
  axis: 'x' | 'y';
  side: 'min' | 'max';
  objectsMm: number;
  printerMm: number;
}

/**
 * The edge of the bed's bounding box the objects pass by the most; null when they stay inside it,
 * which an object that only meets an excluded area or a round bed's curve does.
 */
export function bedOverrun(outlines: BedPoint[][], bed: BedGeometry): BedOverrun | null {
  const points = outlines.flat();
  if (points.length === 0) return null;
  const { originX, originY, width, depth } = describeBed(bed.polygon);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const edges: BedOverrun[] = [
    { axis: 'x', side: 'max', objectsMm: Math.max(...xs), printerMm: originX + width },
    { axis: 'y', side: 'max', objectsMm: Math.max(...ys), printerMm: originY + depth },
    { axis: 'x', side: 'min', objectsMm: Math.min(...xs), printerMm: originX },
    { axis: 'y', side: 'min', objectsMm: Math.min(...ys), printerMm: originY },
  ];
  const past = (edge: BedOverrun) =>
    edge.side === 'max' ? edge.objectsMm - edge.printerMm : edge.printerMm - edge.objectsMm;
  const worst = edges.toSorted((a, b) => past(b) - past(a))[0];
  return worst !== undefined && past(worst) > 0 ? worst : null;
}

/** Whether every outline lies on the bed and off its excluded area. */
export function bedFits(outlines: BedPoint[][], bed: BedGeometry): boolean {
  return outlines.every((outline) =>
    outline.every((point) => {
      const onBed = inside(point, bed.polygon) || onEdge(point, bed.polygon);
      return onBed && (bed.exclude.length === 0 || !inside(point, bed.exclude));
    }),
  );
}

/**
 * The bed a file must fit on this printer: the limits it reports, wider or narrower than the catalog
 * says, or the catalog's bed when it reports none (spec 5.3). A bed that is no rectangle stays, as
 * limits only tell the box around it: a delta reports the square around its circle. The excluded
 * area stays either way.
 */
export function printerBed(bed: BedGeometry, limits: AxisLimits | null): BedGeometry {
  if (limits === null || describeBed(bed.polygon).shape !== 'rectangle') return bed;
  const { minX, minY, maxX, maxY } = limits;
  const polygon: BedPoint[] = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ];
  return { ...bed, polygon };
}

interface PrinterRefusalInput {
  view: PrinterView;
  openRun: boolean;
  /** A person's word to start over stray heat (spec 5.6); other heating refuses all the same. */
  ignoreStrayHeat?: boolean;
}

function printerRefusals(input: PrinterRefusalInput): StartRefusal[] {
  const { view, openRun, ignoreStrayHeat = false } = input;
  const refusals: StartRefusal[] = [];
  if (view.mode === 'out_of_service') refusals.push('out_of_service');
  if (view.state === 'offline' || view.state === 'error') refusals.push('offline');
  if (view.state === 'printing') refusals.push('printing');
  if (view.state === 'paused') refusals.push('paused');
  if (view.state === 'heating') {
    // Heat with a job or a run behind it is that print's own: say what it is, not "something else".
    const job = view.snapshot.job.state;
    if (job === 'printing' || job === 'paused') refusals.push('printing');
    else if (!openRun && !(ignoreStrayHeat && strayHeat(view, openRun))) refusals.push('heating');
  }
  if (openRun) refusals.push('start_in_progress');
  return refusals;
}

/** The outlines of a file's objects that have one. */
export function objectOutlines(objects: Array<{ outline: BedPoint[] | null }>): BedPoint[][] {
  return objects.flatMap((object) => (object.outline === null ? [] : [object.outline]));
}

/**
 * A printer's profile as the start checks read it: `prints` holds the profiles whose plates the
 * printer prints (`printsProfiles`), its own first.
 */
export interface StartProfile {
  id: string;
  prints: readonly string[];
  /** The mode of each profile in `prints` that is not single. */
  modes?: Readonly<Record<string, ProfileMode>>;
  extruders: number;
  bed: BedGeometry;
}

/** What the printer's profile checks of a file's reading: the profile, the bed and the tools. */
function readingRefusals(
  view: PrinterView,
  profile: StartProfile | null,
  reading: {
    profileId: string | null;
    slots: Array<{ feed: SlotFeed }>;
    objects: Array<{ outline: BedPoint[] | null }>;
    idexMode: 'copy' | 'mirror' | null;
  },
): StartRefusal[] {
  const refusals: StartRefusal[] = [];
  if (profile === null || reading.profileId === null || !profile.prints.includes(reading.profileId))
    refusals.push('other_profile');
  else {
    const mode = profile.modes?.[reading.profileId] ?? 'single';
    if ((reading.idexMode ?? 'single') !== mode) refusals.push('mode_mismatch');
    else if (reading.idexMode !== null) refusals.push('copy_mode');
  }
  if (profile !== null) {
    const bed = printerBed(profile.bed, view.snapshot.axisLimits);
    if (!bedFits(objectOutlines(reading.objects), bed)) refusals.push('bed_too_small');
    const tools = reading.slots.filter((slot) => slot.feed === 'tool').length;
    if (tools > profile.extruders) refusals.push('too_many_tools');
  }
  return refusals;
}

/** What stops this version on this printer, with the reason shown (spec 5.3). */
export function startRefusals(
  input: PrinterRefusalInput & {
    profile: StartProfile | null;
    version: {
      plateProfileId: string;
      hasFile: boolean;
      waitingUpload?: boolean;
      slots: Array<{ feed: SlotFeed }>;
      objects: Array<{ outline: BedPoint[] | null }>;
      idexMode: 'copy' | 'mirror' | null;
    };
  },
): StartRefusal[] {
  const { view, profile, version } = input;
  const refusals = readingRefusals(view, profile, {
    profileId: version.plateProfileId,
    slots: version.slots,
    objects: version.objects,
    idexMode: version.idexMode,
  });
  if (!version.hasFile) refusals.push('no_file');
  if (version.waitingUpload === true) refusals.push('waiting_upload');
  return [...refusals, ...printerRefusals(input)];
}

/**
 * What stops a one-off upload on this printer (plain printing 2.3, 2.4): the refusals of a version's
 * file (profile, bed, tools, copy mode) and the printer's, without the ones that need a plate (no
 * file, not printable, waiting upload). `profileId` is the printer profile the file was sliced for,
 * null when the farm could not tell; a file whose reading has filament changes at a pause is refused
 * with `one_off_pause_change`, as those changes are planned from a version's slots and roles.
 */
export function uploadStartRefusals(
  input: PrinterRefusalInput & {
    profile: StartProfile | null;
    upload: {
      profileId: string | null;
      slots: Array<{ feed: SlotFeed }>;
      objects: Array<{ outline: BedPoint[] | null }>;
      idexMode: 'copy' | 'mirror' | null;
      pauseChanges: GcodeAnalysis['pauseChanges'];
    };
  },
): StartRefusal[] {
  const { view, profile, upload } = input;
  const refusals = readingRefusals(view, profile, upload);
  if (upload.pauseChanges.length > 0) refusals.push('one_off_pause_change');
  return [...refusals, ...printerRefusals(input)];
}

/** What a person must settle at the printer before the dialog goes on (spec 5.4). */
export function startHurdles(view: PrinterView): StartHurdle[] {
  const hurdles: StartHurdle[] = [];
  if (view.needsCheck !== null) hurdles.push('needs_check');
  if (view.state === 'awaiting_clear') hurdles.push('not_cleared');
  // A restart a person armed goes first; it frees the printer within a minute (F208).
  if ((view.restartAfterPrint ?? null) !== null) hurdles.push('restart_waiting');
  if ((view.filamentChange ?? null) !== null) hurdles.push('filament_change_open');
  else if (lacksFilament(view)) hurdles.push('no_filament');
  return hurdles;
}

/**
 * Whether a print would start with no filament. Without a plate chosen, a printer whose heads each
 * have a say lacks it once every head does (untracked filament per head design 11.2).
 */
function lacksFilament(view: PrinterView): boolean {
  const heads = viewsPerHead(view);
  if (heads !== null) return heads.every(lacksFilament);
  // The sensor would not stop the print (F213 design 4.5).
  const empty = sensorReading(view.snapshot.filamentSensors) === 'none';
  // A printer a person said is empty, or whose spool went to another printer (untracked filament 6.1).
  const emptied = (view.empty ?? null) !== null;
  return view.filamentOut === true || empty || emptied;
}

/** The newest version before `number` that a printer holds; null when it holds none. */
export function heldBefore(
  versions: Array<{ id: string; number: number }>,
  number: number,
  held: Array<{ versionId: string | null }>,
): number | null {
  const older = versions.filter(
    (version) => version.number < number && held.some((file) => file.versionId === version.id),
  );
  return older.reduce<number | null>((top, { number: n }) => Math.max(top ?? 0, n), null);
}

/**
 * Whether a loaded spool suits a slot's filament profile: a filament linked to the profile, or for a
 * spool entered by hand the same material. Null without a spool or a profile.
 */
export function spoolFits(
  spool: { filamentId: string | null; material: string } | null,
  profile: Pick<FilamentProfile, 'filamentIds' | 'material'> | undefined,
): boolean | null {
  if (spool === null || profile === undefined) return null;
  if (spool.filamentId !== null) return profile.filamentIds.includes(spool.filamentId);
  return spool.material.trim().toLowerCase() === profile.material.trim().toLowerCase();
}

/** What a gram of a filament is counted at on one printer, g/cm³; null when unknown. */
export type DensityOf = (filamentId: string | null) => number | null;

/** What a warning needs of a spool. */
export interface WarnedSpool {
  filamentId: string | null;
  remainingG: number | null;
}

/** What to say about the spool of one slot (spec 5.5). */
function slotWarnings(
  slot: VersionSlot,
  spool: WarnedSpool,
  profiles: FilamentProfile[],
  densityOf: DensityOf,
): SpoolWarning[] {
  const warnings: SpoolWarning[] = [];
  const { filamentId, remainingG } = spool;
  if (filamentId !== null) {
    const profile = profiles.find((candidate) => candidate.id === slot.filamentProfileId);
    if (profile !== undefined && !profile.filamentIds.includes(filamentId)) {
      warnings.push({ kind: 'not_linked', slot: slot.slot, filamentId, profileId: profile.id });
    }
  }
  const needG = neededG(slot.grams, slot.slicerDensity, densityOf(filamentId));
  if (remainingG !== null && remainingG < needG) {
    warnings.push({ kind: 'may_run_short', slot: slot.slot, remainingG, neededG: needG });
  }
  return warnings;
}

/**
 * What to say about the spools a start would use (spec 5.5), which never stops a start. `spools`
 * holds what is known by slot: every tool's on several tools, else the first slot's alone.
 * `densityOf` gives the density a gram of a filament has on the printer (corrected grams design);
 * without it a slot needs the slicer's grams.
 */
export function spoolWarnings(input: {
  slots: VersionSlot[];
  spools: ReadonlyMap<number, WarnedSpool>;
  profiles: FilamentProfile[];
  densityOf?: DensityOf;
}): SpoolWarning[] {
  const { densityOf = () => null } = input;
  return input.slots.flatMap((slot) => {
    const spool = input.spools.get(slot.slot);
    return spool === undefined ? [] : slotWarnings(slot, spool, input.profiles, densityOf);
  });
}

/** A one-off print of a file on the printer (spec 5.1): only the printer's refusals apply. */
export function fileStartRefusals(input: PrinterRefusalInput): StartRefusal[] {
  return printerRefusals(input);
}

/** What the dialog says about a file the manager did not read: its nozzle against the profile's. */
export function fileProfileNote(
  fileNozzleMm: number | null,
  profileNozzleMm: number | null,
): { fileNozzleMm: number | null; profileNozzleMm: number | null; matches: boolean | null } {
  const known = fileNozzleMm !== null && profileNozzleMm !== null;
  return {
    fileNozzleMm,
    profileNozzleMm,
    matches: known ? Math.abs(fileNozzleMm - profileNozzleMm) < 0.001 : null,
  };
}
