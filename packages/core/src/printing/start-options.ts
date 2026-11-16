import { type BedGeometry, type BedPoint, describeBed } from '../bed.ts';
import type { PrinterView } from '../hooks.ts';
import { type AxisLimits, strayHeat } from '../printer.ts';
import type { LotFilament } from '../production/colour-rules.ts';
import type { FilamentProfile } from '../production/model.ts';
import {
  type AllocationLine,
  allocateRun,
  type OrderBook,
  orderAccepts,
  ordersByClaim,
} from '../production/order-book.ts';
import type { RoleSlot, VersionSlot } from '../production/plates.ts';
import type { GcodeAnalysis, SlotFeed } from './gcode-read.ts';

export type StartRefusal =
  | 'other_profile'
  | 'bed_too_small'
  | 'too_many_tools'
  | 'no_file'
  /** The version lacks a file, a print time or a bed temperature. */
  | 'not_printable'
  | 'waiting_upload'
  | 'copy_mode'
  /** A one-off file needs filament changes at a pause, which only a plate version plans (plain printing 2.4). */
  | 'one_off_pause_change'
  | 'offline'
  | 'printing'
  | 'paused'
  | 'heating'
  | 'out_of_service'
  | 'start_in_progress'
  | 'print_writes_off';

/** What a person settles first, in the check window of spec 5.4. */
export type StartHurdle = 'needs_check' | 'not_cleared';

export type SpoolWarning =
  | { kind: 'not_linked'; slot: number; filamentId: string; profileId: string }
  | {
      kind: 'colour_refused';
      slot: number;
      orderId: string;
      batchId: string;
      partId: string;
      roleId: string;
    }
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
  writesAllowed: boolean;
  /** A person's word to start over stray heat (spec 5.6); other heating refuses all the same. */
  ignoreStrayHeat?: boolean;
}

function printerRefusals(input: PrinterRefusalInput): StartRefusal[] {
  const { view, openRun, writesAllowed, ignoreStrayHeat = false } = input;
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
  if (!writesAllowed) refusals.push('print_writes_off');
  return refusals;
}

/** The outlines of a file's objects that have one. */
export function objectOutlines(objects: Array<{ outline: BedPoint[] | null }>): BedPoint[][] {
  return objects.flatMap((object) => (object.outline === null ? [] : [object.outline]));
}

/** What the printer's profile checks of a file's reading: the profile, the bed and the tools. */
function readingRefusals(
  view: PrinterView,
  profile: { id: string; extruders: number; bed: BedGeometry } | null,
  reading: {
    profileId: string | null;
    slots: Array<{ feed: SlotFeed }>;
    objects: Array<{ outline: BedPoint[] | null }>;
  },
): StartRefusal[] {
  const refusals: StartRefusal[] = [];
  if (profile === null || profile.id !== reading.profileId) refusals.push('other_profile');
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
    profile: { id: string; extruders: number; bed: BedGeometry } | null;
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
  });
  if (!version.hasFile) refusals.push('no_file');
  if (version.waitingUpload === true) refusals.push('waiting_upload');
  if (version.idexMode !== null) refusals.push('copy_mode');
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
    profile: { id: string; extruders: number; bed: BedGeometry } | null;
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
  if (upload.idexMode !== null) refusals.push('copy_mode');
  if (upload.pauseChanges.length > 0) refusals.push('one_off_pause_change');
  return [...refusals, ...printerRefusals(input)];
}

/** What a person must settle at the printer before the dialog goes on (spec 5.4). */
export function startHurdles(view: PrinterView): StartHurdle[] {
  const hurdles: StartHurdle[] = [];
  if (view.needsCheck !== null) hurdles.push('needs_check');
  if (view.state === 'awaiting_clear') hurdles.push('not_cleared');
  return hurdles;
}

/**
 * The roles of each part printed by a slot loaded at a pause, by part: their filament is chosen at
 * the change (spec 6.1), so nothing is known of them at the start.
 */
export function rolesAtPause(
  slots: Array<{ slot: number; feed: SlotFeed }>,
  roles: RoleSlot[],
): Record<string, string[]> {
  const first = slots[0]?.slot;
  const later = slots.filter(({ slot, feed }) => feed === 'pause' && slot !== first);
  const undecided: Record<string, string[]> = {};
  for (const { partId, roleId, slot } of roles) {
    if (!later.some((candidate) => candidate.slot === slot)) continue;
    undecided[partId] = [...(undecided[partId] ?? []), roleId];
  }
  return undecided;
}

/** A plate's parts over open batches (spec 5.2), the given order first. */
export function proposeAllocation(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  plate: {
    yields: Record<string, number>;
    filaments: Record<string, Record<string, LotFilament>>;
    undecided?: Record<string, string[]>;
  },
  firstOrderId: string | null,
): AllocationLine[] {
  if (firstOrderId === null) return allocateRun(book, running, plate, null);
  const rest = ordersByClaim(book).filter((order) => order.id !== firstOrderId);
  const preference = [{ id: firstOrderId }, ...rest];
  return allocateRun(
    book,
    running,
    plate,
    preference.map((order) => ({ orderId: order.id, parts: null })),
  );
}

/**
 * The scheduler's reservation as batches (spec 11.1, item 1): within each order its oldest open
 * batches that need the part and accept the filaments of the slots. Parts an order no longer needs
 * go to none. Null when the order that set the plate's rank gets nothing: the scheduler decides again.
 */
export function reservationLines(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  plate: {
    yields: Record<string, number>;
    roles: RoleSlot[];
    slots: Array<{ slot: number; feed: SlotFeed }>;
  },
  reservation: {
    allocation: Array<{ orderId: string; parts: Record<string, number> }>;
    leadOrderId: string;
  },
  slots: Array<{ slot: number; filamentId: string | null }>,
): AllocationLine[] | null {
  const filaments: Record<string, Record<string, LotFilament>> = {};
  for (const { partId, roleId, slot } of plate.roles) {
    const filamentId = slots.find((candidate) => candidate.slot === slot)?.filamentId ?? null;
    const part = filaments[partId] ?? {};
    part[roleId] =
      filamentId === null ? { kind: 'unknown' } : { kind: 'filaments', filamentIds: [filamentId] };
    filaments[partId] = part;
  }
  const lines = allocateRun(
    book,
    running,
    { yields: plate.yields, filaments, undecided: rolesAtPause(plate.slots, plate.roles) },
    reservation.allocation,
  );
  return lines.some((line) => line.orderId === reservation.leadOrderId) ? lines : null;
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

/** What a warning needs of a spool. */
export interface WarnedSpool {
  filamentId: string | null;
  remainingG: number | null;
}

/** What to say about the spool of one slot (spec 5.5). */
function slotWarnings(
  slot: VersionSlot,
  spool: WarnedSpool,
  input: {
    profiles: FilamentProfile[];
    lines: AllocationLine[];
    book: OrderBook;
    roles: RoleSlot[];
  },
): SpoolWarning[] {
  const { profiles, lines, book, roles } = input;
  const warnings: SpoolWarning[] = [];
  const { filamentId, remainingG } = spool;
  if (filamentId !== null) {
    const profile = profiles.find((candidate) => candidate.id === slot.filamentProfileId);
    if (profile !== undefined && !profile.filamentIds.includes(filamentId)) {
      warnings.push({ kind: 'not_linked', slot: slot.slot, filamentId, profileId: profile.id });
    }
    const filament: LotFilament = { kind: 'filaments', filamentIds: [filamentId] };
    for (const { orderId, batchId, partId } of lines) {
      if (orderId === null || batchId === null) continue;
      for (const role of roles) {
        if (role.partId !== partId || role.slot !== slot.slot) continue;
        if (orderAccepts(book, orderId, partId, { [role.roleId]: filament })) continue;
        warnings.push({
          kind: 'colour_refused',
          slot: slot.slot,
          orderId,
          batchId,
          partId,
          roleId: role.roleId,
        });
      }
    }
  }
  if (remainingG !== null && remainingG < slot.grams) {
    warnings.push({ kind: 'may_run_short', slot: slot.slot, remainingG, neededG: slot.grams });
  }
  return warnings;
}

/**
 * What to say about the spools a start would use (spec 5.5), which never stops a start. `spools`
 * holds what is known by slot: every tool's on several tools, else the first slot's alone.
 */
export function spoolWarnings(input: {
  slots: VersionSlot[];
  spools: ReadonlyMap<number, WarnedSpool>;
  profiles: FilamentProfile[];
  lines: AllocationLine[];
  book: OrderBook;
  roles: RoleSlot[];
}): SpoolWarning[] {
  return input.slots.flatMap((slot) => {
    const spool = input.spools.get(slot.slot);
    return spool === undefined ? [] : slotWarnings(slot, spool, input);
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
