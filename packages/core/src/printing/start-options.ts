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
import type { SlotFeed } from './gcode-read.ts';

export type StartRefusal =
  | 'other_profile'
  | 'bed_too_small'
  | 'too_many_tools'
  /** Part 1 starts one spool only; gone in Task 6.4. */
  | 'several_tools'
  | 'no_file'
  /** The version lacks a file, a print time or a bed temperature. */
  | 'not_printable'
  | 'waiting_upload'
  | 'copy_mode'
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
  if (view.state === 'heating' && !(ignoreStrayHeat && strayHeat(view, openRun))) {
    refusals.push('heating');
  }
  if (openRun) refusals.push('start_in_progress');
  if (!writesAllowed) refusals.push('print_writes_off');
  return refusals;
}

/** The outlines of a file's objects that have one. */
export function objectOutlines(objects: Array<{ outline: BedPoint[] | null }>): BedPoint[][] {
  return objects.flatMap((object) => (object.outline === null ? [] : [object.outline]));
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
  const refusals: StartRefusal[] = [];
  if (profile?.id !== version.plateProfileId) refusals.push('other_profile');
  if (profile !== null) {
    const bed = printerBed(profile.bed, view.snapshot.axisLimits);
    if (!bedFits(objectOutlines(version.objects), bed)) refusals.push('bed_too_small');
    const tools = version.slots.filter((slot) => slot.feed === 'tool').length;
    if (tools > profile.extruders) refusals.push('too_many_tools');
    else if (tools > 1) refusals.push('several_tools');
  }
  if (!version.hasFile) refusals.push('no_file');
  if (version.waitingUpload === true) refusals.push('waiting_upload');
  if (version.idexMode !== null) refusals.push('copy_mode');
  return [...refusals, ...printerRefusals(input)];
}

/** What a person must settle at the printer before the dialog goes on (spec 5.4). */
export function startHurdles(view: PrinterView): StartHurdle[] {
  const hurdles: StartHurdle[] = [];
  if (view.needsCheck !== null) hurdles.push('needs_check');
  if (view.state === 'awaiting_clear') hurdles.push('not_cleared');
  return hurdles;
}

/** A plate's parts over open batches (spec 5.2), the given order first. */
export function proposeAllocation(
  book: OrderBook,
  running: Map<string, Record<string, number>>,
  plate: {
    yields: Record<string, number>;
    filaments: Record<string, Record<string, LotFilament>>;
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

/**
 * What to say about a loaded spool (spec 5.5), which never stops a start. Part 1 knows one spool: the
 * one the first slot prints with.
 */
export function spoolWarnings(input: {
  slots: VersionSlot[];
  spool: { filamentId: string | null; remainingG: number | null } | null;
  profiles: FilamentProfile[];
  lines: AllocationLine[];
  book: OrderBook;
  roles: RoleSlot[];
}): SpoolWarning[] {
  const { spool, profiles, lines, book, roles } = input;
  const slot = input.slots[0];
  if (spool === null || slot === undefined) return [];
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
