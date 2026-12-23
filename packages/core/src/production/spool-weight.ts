/** Use still to be worked out: grams Spoolman counted on one printer at one density. */
export interface SpoolLeg {
  usedG: number;
  printerId: string | null;
  /** Spoolman's density then, g/cm³; null when it had none or nobody knows. */
  density: number | null;
}

/**
 * What the farm keeps of a spool to know what is really left on it (corrected grams design). The
 * point is a moment with both weights known: what Spoolman counted as used and what was really used.
 * Only the use after it is corrected, for the printer the spool is on or was on last.
 */
export interface SpoolWeightRecord {
  spoolId: string;
  /** When Spoolman registered the spool: another date under the same id is another spool. */
  registeredAt: Date | null;
  /** Spoolman's used weight as last seen. */
  seenUsedG: number;
  /** Spoolman's density that the use since the point is counted at, g/cm³. */
  density: number | null;
  /** The printer the use since the point counts for; null when unknown. */
  printerId: string | null;
  pointUsedG: number;
  /** Really used by the point, without `legs`. */
  realG: number;
  /** Use before the point that is still to be added to `realG`. */
  legs: SpoolLeg[];
  /** The printers whose use made `realG` differ from Spoolman's. */
  realFrom: string[];
  pointAt: Date;
  /** Every change of the used weight that was not printing, summed. */
  notPrintedG: number;
  /** When a runout paused a print on the spool. */
  runoutAt: Date | null;
  /** When the spool, having left a printer, is to be settled in Spoolman. */
  dueAt: Date | null;
  /** A weight on its way to Spoolman: what it had and what it gets. */
  write: { fromG: number; toG: number } | null;
}

/** The density a filament has on a printer, g/cm³; null when it has none of its own there. */
export type PrinterDensityOf = (printerId: string, filamentId: string) => number | null;

/**
 * Why the grams left are not Spoolman's: the printer that takes more or less and the share it does;
 * both null when the use on several printers makes the difference.
 */
export interface SpoolCorrection {
  printerId: string | null;
  share: number | null;
}

/** A rise by this much on a printer that prints nothing is a weight set by hand, not loading. */
export const HAND_SET_MIN_G = 10;
/** Weights this close are the same. */
const SAME_G = 0.05;
/** A printer that moved the weight by less is not named. */
const NAMED_MIN_G = 0.5;

/** What a gram Spoolman counted on the printer at `density` really weighs. */
function ratio(
  printerId: string | null,
  density: number | null,
  filamentId: string,
  densityOf: PrinterDensityOf,
): number {
  if (printerId === null || density === null || density <= 0) return 1;
  const own = densityOf(printerId, filamentId);
  return own === null || own <= 0 ? 1 : own / density;
}

/** Moves the point to `usedG`; the use since the last one waits to be worked out. */
export function closeLeg(record: SpoolWeightRecord, usedG: number, at: Date): SpoolWeightRecord {
  const { printerId, density } = record;
  const sinceG = usedG - record.pointUsedG;
  const legs = sinceG > 0 ? [...record.legs, { usedG: sinceG, printerId, density }] : record.legs;
  return { ...record, pointUsedG: usedG, legs, pointAt: at };
}

/** Adds the use that waited to what was really used. */
export function workOutLegs(
  record: SpoolWeightRecord,
  filamentId: string,
  densityOf: PrinterDensityOf,
): SpoolWeightRecord {
  if (record.legs.length === 0) return record;
  let { realG } = record;
  const from = new Set(record.realFrom);
  for (const { usedG, printerId, density } of record.legs) {
    const realLegG = usedG * ratio(printerId, density, filamentId, densityOf);
    realG += realLegG;
    if (printerId !== null && Math.abs(realLegG - usedG) >= NAMED_MIN_G) from.add(printerId);
  }
  return { ...record, realG, legs: [], realFrom: [...from] };
}

/**
 * Puts the point at a used weight that no print made, as really used: a person set it in Spoolman, or
 * the farm wrote it.
 */
export function setByHand(record: SpoolWeightRecord, usedG: number, at: Date): SpoolWeightRecord {
  return {
    ...record,
    seenUsedG: usedG,
    pointUsedG: usedG,
    realG: usedG,
    legs: [],
    realFrom: [],
    pointAt: at,
    notPrintedG: record.notPrintedG + usedG - record.seenUsedG,
    write: null,
  };
}

/**
 * Takes in the used weight Spoolman shows now. A drop is a person's doing. A rise is use, unless
 * nothing could use the spool (`none`), or the printer prints nothing and it is more than loading
 * filament takes (`little`). The farm's own write that arrived counts as neither; on a printer it may
 * show with use already on top of it.
 */
export function sawUsed(
  record: SpoolWeightRecord,
  usedG: number,
  now: { mayUse: 'any' | 'little' | 'none'; at: Date },
): SpoolWeightRecord {
  const { write } = record;
  if (write !== null && Math.abs(usedG - write.toG) < SAME_G) {
    return setByHand(record, usedG, now.at);
  }
  if (write !== null && now.mayUse !== 'none' && isPast(write, usedG)) {
    return sawUsed(setByHand(record, write.toG, now.at), usedG, now);
  }
  const riseG = usedG - record.seenUsedG;
  if (Math.abs(riseG) < SAME_G) return record;
  const byHandFromG =
    now.mayUse === 'any' ? Number.POSITIVE_INFINITY : now.mayUse === 'little' ? HAND_SET_MIN_G : 0;
  if (riseG < 0 || riseG >= byHandFromG) return setByHand(record, usedG, now.at);
  return { ...record, seenUsedG: usedG, write: null };
}

/** Whether a used weight says that a write arrived and use followed: use alone would not get there. */
function isPast({ fromG, toG }: { fromG: number; toG: number }, usedG: number): boolean {
  return usedG > toG && (toG > fromG || usedG < fromG - SAME_G);
}

/**
 * What is left on a spool. `densityOf` is null while the densities were not read: where the number
 * depends on them it is Spoolman's then, and `realG` null. `realG` is what was really used, which may
 * be more than the whole spool. `correction` is null while the number is Spoolman's; its share is left
 * out when it does not explain the difference, as when Spoolman's density changed after the use.
 */
export function spoolLeft(
  record: SpoolWeightRecord,
  spool: { filamentId: string; wholeG: number | null; remainingG: number | null },
  densityOf: PrinterDensityOf | null,
): { leftG: number | null; realG: number | null; correction: SpoolCorrection | null } {
  const { filamentId, wholeG, remainingG } = spool;
  const sinceG = record.seenUsedG - record.pointUsedG;
  if (densityOf === null && (record.legs.length > 0 || (sinceG > 0 && record.printerId !== null))) {
    return { leftG: remainingG, realG: null, correction: null };
  }
  const known = densityOf ?? (() => null);
  const settled = workOutLegs(record, filamentId, known);
  const { printerId, density } = settled;
  const k = ratio(printerId, density, filamentId, known);
  const realG = settled.realG + sinceG * k;
  const from = new Set(settled.realFrom);
  if (printerId !== null && Math.abs(sinceG * (k - 1)) >= NAMED_MIN_G) from.add(printerId);
  const same = from.size === 0 && Math.abs(realG - record.seenUsedG) < NAMED_MIN_G;
  if (wholeG === null || same) return { leftG: remainingG, realG, correction: null };
  const [only] = from;
  const ownShare =
    from.size === 1 && only !== undefined ? ratio(only, density, filamentId, known) - 1 : 0;
  // The grams that share would have to come from: more than Spoolman counted, or less than none?
  const fromG = ownShare === 0 ? 0 : (realG - record.seenUsedG) / ownShare;
  const share = fromG < 0 || fromG > record.seenUsedG + 1 ? 0 : ownShare;
  return {
    leftG: Math.max(0, wholeG - realG),
    realG,
    correction:
      share === 0 || only === undefined
        ? { printerId: null, share: null }
        : { printerId: only, share },
  };
}
