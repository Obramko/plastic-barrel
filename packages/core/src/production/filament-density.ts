/** A used-up spool as Spoolman keeps it: an archived spool. */
export interface ArchivedSpool {
  id: string;
  filamentId: string;
  /** Grams of filament on it when new (Spoolman's spool or filament weight); null when unknown. */
  initialG: number | null;
  /** Grams Spoolman recorded as used, turned from length with the density of the moment. */
  usedG: number;
  /** Spoolman's `first_used` and `last_used`; null when it has none. */
  firstUsedAt: Date | null;
  lastUsedAt: Date | null;
  /** When it was registered in Spoolman. Left out by lists that do not carry it. */
  registeredAt?: Date | null;
}

/** A density the farm wrote to Spoolman for a filament. */
export interface DensityCorrection {
  filamentId: string;
  /** g/cm³ before and after. */
  fromDensity: number;
  toDensity: number;
  at: Date;
}

/** What a filament's used-up spools say its density is. */
export interface DensityHistory {
  /** The median of the spools kept, g/cm³ to three decimals; null without any. */
  density: number | null;
  /** How many spools the density comes from. */
  spools: number;
  /** Archived spools left out: no weight, no use, in use across a correction, or too far off. */
  discarded: number;
  /** Whether writing `density` to Spoolman is offered. */
  correctable: boolean;
}

/** A spool whose density is further than this from Spoolman's was archived early or mistyped. */
export const DENSITY_DISCARD_RATIO = 0.15;
/** At least this many spools before a correction is offered. */
export const DENSITY_MIN_SPOOLS = 2;
/** A difference under this share of Spoolman's density is not worth a correction. */
export const DENSITY_MIN_DIFFERENCE = 0.02;

// Ratios that land exactly on a limit must not fall to the wrong side by a rounding error.
const EPSILON = 1e-9;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The density a spool was recorded with: Spoolman turns the length a printer reports into grams with
 * the filament's density of that moment, and keeps only the grams. Before any correction by the farm
 * that is today's density; after one, the density in effect when the spool was last used. Null when
 * the spool was in use while the density changed, or its dates are unknown.
 *
 * @param all the densities the farm wrote, of any filament
 */
export function densityAtUse(
  spool: {
    filamentId: string;
    firstUsedAt?: Date | null | undefined;
    lastUsedAt?: Date | null | undefined;
  },
  current: number | null,
  all: readonly DensityCorrection[],
): number | null {
  const corrections = all
    .filter((c) => c.filamentId === spool.filamentId)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  if (corrections.length === 0) return current;
  const { firstUsedAt, lastUsedAt } = spool;
  if (firstUsedAt == null || lastUsedAt == null) return null;
  const first = firstUsedAt.getTime();
  const last = lastUsedAt.getTime();
  if (corrections.some((c) => c.at.getTime() > first && c.at.getTime() < last)) return null;
  const before = corrections.filter((c) => c.at.getTime() <= first);
  const latest = before.at(-1);
  return latest === undefined ? (corrections[0]?.fromDensity ?? current) : latest.toDensity;
}

/**
 * One used-up spool's density: initial weight × the density it was counted at ÷ used weight. Null
 * when it has no initial weight or no use, was in use while the farm changed the density, or lies
 * more than 15 % from `current`.
 */
function spoolDensity(
  spool: ArchivedSpool,
  current: number | null,
  corrections: readonly DensityCorrection[],
): number | null {
  if (current === null || current <= 0 || spool.initialG === null || spool.usedG <= 0) return null;
  const atUse = densityAtUse(spool, current, corrections);
  if (atUse === null) return null;
  const density = (spool.initialG * atUse) / spool.usedG;
  if (Math.abs(density / current - 1) > DENSITY_DISCARD_RATIO + EPSILON) return null;
  return density;
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * A filament's density from its used-up spools (spec 12.3, step 1). A spool's real density is its
 * initial weight over the length it gave times the filament's cross-section; since Spoolman stores
 * that length as grams at the density of the moment, this is initial weight × density at use ÷ used
 * weight, and the diameter cancels out. Spools further than 15 % from `current` are left out, the
 * rest are combined by their median: a spool archived with some filament left still pulls a mean,
 * while the median ignores it once there are three. A correction is offered from two spools and a
 * difference of 2 % or more.
 *
 * @param current the filament's density in Spoolman, g/cm³; null when it has none
 * @param corrections the densities the farm wrote, of any filament
 */
export function filamentDensityHistory(
  current: number | null,
  spools: readonly ArchivedSpool[],
  corrections: readonly DensityCorrection[],
): DensityHistory {
  const densities: number[] = [];
  for (const spool of spools) {
    const density = spoolDensity(spool, current, corrections);
    if (density !== null) densities.push(density);
  }
  const discarded = spools.length - densities.length;
  if (current === null || densities.length === 0) {
    return { density: null, spools: 0, discarded, correctable: false };
  }
  const density = round3(median(densities));
  return {
    density,
    spools: densities.length,
    discarded,
    correctable:
      densities.length >= DENSITY_MIN_SPOOLS &&
      Math.abs(density - current) / current >= DENSITY_MIN_DIFFERENCE - EPSILON,
  };
}

/** A filament's density on one printer: what that printer's reported length weighs. */
export interface PrinterDensity {
  printerId: string;
  /** The median of the printer's spools, g/cm³ to three decimals. */
  density: number;
  /** How many spools it comes from, at least `DENSITY_MIN_SPOOLS`. */
  spools: number;
}

/**
 * A filament's density on each printer (density per printer, F162 step 2): the used-up spools that
 * stood on one printer only, by the rules of `filamentDensityHistory`, combined per printer by their
 * median from two spools on. It holds the printer's extruder and flow as well as the plastic. A spool
 * the history does not know, or one that stood on several printers, counts for none. Ordered by
 * printer id.
 *
 * @param printersOf the printers the spool history says a spool stood on
 */
export function printerDensities(
  current: number | null,
  spools: readonly ArchivedSpool[],
  corrections: readonly DensityCorrection[],
  printersOf: (spoolId: string) => readonly string[],
): PrinterDensity[] {
  const byPrinter = new Map<string, number[]>();
  for (const spool of spools) {
    const printers = printersOf(spool.id);
    const [printerId] = printers;
    if (printers.length !== 1 || printerId === undefined) continue;
    const density = spoolDensity(spool, current, corrections);
    if (density === null) continue;
    byPrinter.set(printerId, [...(byPrinter.get(printerId) ?? []), density]);
  }
  return [...byPrinter]
    .filter(([, densities]) => densities.length >= DENSITY_MIN_SPOOLS)
    .map(([printerId, densities]) => ({
      printerId,
      density: round3(median(densities)),
      spools: densities.length,
    }))
    .sort((a, b) => (a.printerId < b.printerId ? -1 : a.printerId > b.printerId ? 1 : 0));
}
