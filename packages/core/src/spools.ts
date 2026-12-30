import type {
  NamedSpoolCorrection,
  SpoolmanFilament,
  SpoolmanStockSpool,
} from './production/spoolman.ts';

/** The filament loaded on a printer (scheduler spec 8.1). */
export interface Spool {
  /** The Spoolman spool id; null for a manual filament (I18). */
  id: string | null;
  /**
   * The Spoolman id of the spool's filament; null for a manual filament, when Spoolman does not
   * say, and while the printer uses another Spoolman than the farm's (M2a plan R2a).
   */
  filamentId: string | null;
  material: string;
  colour: string;
  /** The low end of the remaining-weight estimate; null when unknown (spec 4.5.4). */
  remainingG: number | null;
  /** The spool's weight when full, from Spoolman; null when unknown (H18). */
  initialG: number | null;
  source: 'spoolman' | 'manual';
  /** The filament's name in Spoolman; null when it has none. Left out for a hand-entered filament and where nobody read it. */
  filamentName?: string | null;
  /** The filament's maker in Spoolman; null when it has none. */
  vendor?: string | null;
  /** Spoolman's `multi_color_hexes` as `#rrggbb` values; null for a single colour. */
  multiColourHexes?: string[] | null;
  /** Spoolman's `multi_color_direction`; null for a single colour. */
  multiColourKind?: 'coaxial' | 'longitudinal' | null;
  /** The spool's comment in Spoolman; null when it has none. */
  comment?: string | null;
  /** Grams left as Spoolman has them; null when unknown. Left out where `remainingG` is that number. */
  spoolmanG?: number | null;
  /** Why `remainingG` is not Spoolman's (corrected grams design); null or left out while it is. */
  correction?: NamedSpoolCorrection | null;
}

/** What the scheduler advises about a spool that will run out (scheduler spec 8.3). */
export interface RunoutAdvice {
  advice: 'change_now' | 'leave_it' | 'none';
  /** The idle time the runout would cause if the spool is left. */
  idleS: number;
  runoutAt: Date | null;
}

/** When the spool runs out during a print that starts at printAt, at the share of the plate's filament the spool still holds; null when it is enough or unknown (remaining null counts as enough). */
export function runoutAt(
  printAt: Date,
  plate: { durationS: number; filamentG: number },
  spoolG: number | null,
): Date | null {
  if (spoolG === null || spoolG >= plate.filamentG) return null;
  const afterS = Math.floor((plate.durationS * Math.max(0, spoolG)) / plate.filamentG);
  return new Date(printAt.getTime() + afterS * 1000);
}

/** The least width of a runout period: Spoolman counts in whole grams (main spec 4.5.14). */
const RUNOUT_WIDTH_MIN_G = 10;

/** The share of the whole spool a runout period spans on either side before any runout was measured. */
const RUNOUT_WIDTH_SHARE = 0.05;

/**
 * When a spool short of a plate may run out in a print from `printAt` to `endsAt` (main spec
 * 4.5.14): its weight left less and more a width, 5 % of the whole spool and at least 10 g, spread
 * over the print as the plate's filament is. The period stops at the print's start and end. Null
 * when the spool covers the plate or its weight is unknown.
 */
export function runoutPeriod(args: {
  printAt: Date;
  endsAt: Date;
  plateG: number;
  remainingG: number | null;
  /** The spool's weight when full, as far as the farm knows. */
  wholeG: number;
}): { from: Date; to: Date } | null {
  const { printAt, endsAt, plateG, remainingG } = args;
  if (remainingG === null || plateG <= 0 || remainingG >= plateG) return null;
  const widthG = Math.max(RUNOUT_WIDTH_MIN_G, args.wholeG * RUNOUT_WIDTH_SHARE);
  const spanMs = endsAt.getTime() - printAt.getTime();
  const after = (grams: number) =>
    new Date(
      printAt.getTime() + Math.round((spanMs * Math.min(Math.max(grams, 0), plateG)) / plateG),
    );
  return { from: after(remainingG - widthG), to: after(remainingG + widthG) };
}

/** Grams left after the plate; null when unknown. When the spool runs out mid-print it is swapped for a full one: the spool's initialG when known, else fullSpoolG (H18), minus what the rest of the plate needs. */
export function spoolAfter(
  spool: Pick<Spool, 'remainingG' | 'initialG'>,
  plate: { filamentG: number },
  fullSpoolG: number,
): number | null {
  if (spool.remainingG === null) return null;
  if (spool.remainingG >= plate.filamentG) return spool.remainingG - plate.filamentG;
  return (spool.initialG ?? fullSpoolG) - (plate.filamentG - spool.remainingG);
}

/**
 * What to tell people about a spool that will run out (scheduler spec 8.3, 8.4, main spec 4.5.8): 'change_now' when leaving it would idle the printer longer than maxIdleS; 'leave_it' when the visit that swaps it comes within maxIdleS; 'none' without a runout. swapAt is when that visit is done with the spool, null past the horizon. idleS is the wait from the runout to swapAt, without an end when no visit swaps it.
 *
 * A runout at or before `now` is an estimate the spool outlived: it runs out any moment and nobody
 * knows how long it lasts, so the advice is 'change_now' and idleS counts from now. Leaving it would
 * save a few grams at the risk of a pause the forecast cannot size.
 */
export function runoutAdvice(args: {
  runoutAt: Date | null;
  swapAt: Date | null;
  now: Date;
  maxIdleS: number;
}): RunoutAdvice {
  const { runoutAt: runout, swapAt, now, maxIdleS } = args;
  if (runout === null) return { advice: 'none', idleS: 0, runoutAt: null };
  const past = runout.getTime() <= now.getTime();
  const from = past ? now : runout;
  // With no visit after the runout nobody is known to come: the wait has no end the forecast sees.
  const idleS =
    swapAt === null ? Number.POSITIVE_INFINITY : (swapAt.getTime() - from.getTime()) / 1000;
  const advice = past || idleS > maxIdleS ? 'change_now' : 'leave_it';
  return { advice, idleS, runoutAt: runout };
}

type LabelFactKey = 'filamentName' | 'vendor' | 'multiColourHexes' | 'multiColourKind' | 'comment';

/** A loaded spool as a printer's view shows it: every label and weight fact present, null where unknown. */
export type SpoolView = Spool & Required<Pick<Spool, LabelFactKey | 'spoolmanG' | 'correction'>>;

/** The label facts of a spool reading, each null where the reading has none (spool label design). */
export function spoolLabelFactsOf(
  reading: Pick<Spool, LabelFactKey>,
): Required<Pick<Spool, LabelFactKey>> {
  return {
    filamentName: reading.filamentName ?? null,
    vendor: reading.vendor ?? null,
    multiColourHexes: reading.multiColourHexes ?? null,
    multiColourKind: reading.multiColourKind ?? null,
    comment: reading.comment ?? null,
  };
}

/** Spoolman's own weight beside the farm's, for a spool of Spoolman's; null for both on any other. */
export function spoolmanWeightOf(
  spool: Pick<Spool, 'source' | 'remainingG' | 'spoolmanG' | 'correction'>,
): Required<Pick<Spool, 'spoolmanG' | 'correction'>> {
  if (spool.source === 'manual') return { spoolmanG: null, correction: null };
  const { remainingG, spoolmanG = remainingG, correction = null } = spool;
  return { spoolmanG, correction };
}

/** The weight of a spool in the farm's Spoolman, as a loaded spool shows it. */
export function stockWeightOf(
  stock: SpoolmanStockSpool,
): Required<Pick<Spool, 'remainingG' | 'initialG' | 'spoolmanG' | 'correction'>> {
  const { remainingG, usedG, spoolmanG = remainingG, correction = null } = stock;
  // Spoolman stops the weight left at zero, so used plus left is the whole spool where it says none.
  const initialG = stock.wholeG ?? (spoolmanG === null ? null : spoolmanG + usedG);
  return { remainingG, initialG, spoolmanG, correction };
}

/**
 * A spool in the farm's Spoolman as a loaded spool shows it, with everything its label needs.
 * `filaments` is the same Spoolman's list; null while it has not answered.
 */
export function stockSpoolView(
  stock: SpoolmanStockSpool,
  filaments: readonly SpoolmanFilament[] | null,
): SpoolView & { id: string } {
  const filament = filaments?.find((candidate) => candidate.id === stock.filamentId);
  const hex = filament?.colourHex ?? filament?.translucentHex;
  return {
    id: stock.id,
    filamentId: stock.filamentId,
    material: filament?.material ?? '',
    // Spoolman's own form: hex digits without `#`.
    colour: hex?.slice(1).toUpperCase() ?? '',
    ...stockWeightOf(stock),
    source: 'spoolman',
    filamentName: filament?.name ?? null,
    vendor: filament?.vendor ?? null,
    multiColourHexes: filament?.multiColourHexes ?? null,
    multiColourKind: filament?.multiColourKind ?? null,
    comment: stock.comment ?? null,
  };
}
