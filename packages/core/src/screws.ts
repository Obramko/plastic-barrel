import type { AxisLimits } from './printer.ts';

/**
 * Bed screws (bed screws design): the screws Klipper's `[screws_tilt_adjust]` lists and what one
 * measurement says about each.
 */

/** A screw's thread as Klipper's `screw_thread` names it: the way it turns to lower the bed, and its size. */
export type ScrewThread =
  | 'CW-M3'
  | 'CCW-M3'
  | 'CW-M4'
  | 'CCW-M4'
  | 'CW-M5'
  | 'CCW-M5'
  | 'CW-M6'
  | 'CCW-M6';

export const SCREW_THREADS: readonly ScrewThread[] = [
  'CW-M3',
  'CCW-M3',
  'CW-M4',
  'CCW-M4',
  'CW-M5',
  'CCW-M5',
  'CW-M6',
  'CCW-M6',
];

/** A levelling screw: Klipper's id (`screw1`) and where the nozzle stands to probe over it, in mm. */
export interface BedScrew {
  id: string;
  x: number;
  y: number;
}

/** The screws a printer measures, in Klipper's order (the first is the base), and their thread. */
export interface ScrewsTiltConfig {
  screws: BedScrew[];
  thread: ScrewThread;
}

/** One screw of a measurement, as Klipper keeps it. */
export interface ScrewResult {
  id: string;
  /** The probed height over the screw, in mm. */
  z: number;
  /** Which way to turn the screw. */
  sign: 'CW' | 'CCW';
  /** How far to turn it, full turns and minutes of a clock face: `01:15`. */
  adjust: string;
  /** Whether this is the screw the others are measured against. */
  base: boolean;
}

/**
 * Where a screw sits on the bed, the bed cut into thirds each way (bed screws 7.4): front, middle and
 * back from the lowest Y; left, centre and right from the lowest X. The screw in the middle of the
 * bed is `centre`.
 */
export type ScrewPlace =
  | 'front left'
  | 'front centre'
  | 'front right'
  | 'middle left'
  | 'centre'
  | 'middle right'
  | 'back left'
  | 'back centre'
  | 'back right';

function third(value: number, min: number, max: number): 0 | 1 | 2 {
  const span = max - min;
  if (span <= 0) return 1;
  const share = (value - min) / span;
  return share < 1 / 3 ? 0 : share < 2 / 3 ? 1 : 2;
}

/** The place of a screw on the bed. */
export function screwPlace(screw: Pick<BedScrew, 'x' | 'y'>, bed: AxisLimits): ScrewPlace {
  const row = (['front', 'middle', 'back'] as const)[third(screw.y, bed.minY, bed.maxY)];
  const column = (['left', 'centre', 'right'] as const)[third(screw.x, bed.minX, bed.maxX)];
  if (row === 'middle' && column === 'centre') return 'centre';
  return `${row} ${column}` as ScrewPlace;
}

/**
 * Whether the screws stand in the corner layout (bed screws 7.3): exactly four, two on the left half
 * of the bed and two on the right, each pair with one screw on the front half and one on the back.
 */
export function cornerLayout(
  screws: readonly Pick<BedScrew, 'x' | 'y'>[],
  bed: AxisLimits,
): boolean {
  if (screws.length !== 4) return false;
  const midX = (bed.minX + bed.maxX) / 2;
  const midY = (bed.minY + bed.maxY) / 2;
  const pairs = [
    screws.filter((screw) => screw.x < midX),
    screws.filter((screw) => screw.x >= midX),
  ];
  return pairs.every(
    (pair) => pair.length === 2 && pair.filter((screw) => screw.y < midY).length === 1,
  );
}

/** What one measurement says about a screw: the base, level within tolerance, or one to turn. */
export type ScrewState = 'base' | 'level' | 'turn';

/** The verdict of one measurement (bed screws 5.1, 6.1). */
export interface ScrewsVerdict {
  /**
   * Every screw in Klipper's order, with its height above the base screw's in mm, rounded to a
   * thousandth: above 0 the bed stands higher over this screw.
   */
  screws: Array<{ id: string; state: ScrewState; diffMm: number }>;
  /** How many screws are out of tolerance. */
  out: number;
  /** How many screws are measured against the base. */
  of: number;
  /** The largest difference from the base, in mm. */
  maxDiffMm: number;
  /** The printer log's line: `front right CW 01:15, back right CCW 00:20; 2 of 3 out of 0.05 mm`. */
  message: string;
}

function thousandths(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * The verdict of a measurement: a screw is level when its height is within `toleranceMm` of the base
 * screw's (bed screws 5.1), whatever turn Klipper gives it. The log names screws by their place on
 * the bed, in English; a screw the config does not list keeps Klipper's id.
 */
export function screwsVerdict(
  results: readonly ScrewResult[],
  toleranceMm: number,
  screws: readonly BedScrew[],
  bed: AxisLimits,
): ScrewsVerdict {
  const base = results.find((result) => result.base) ?? results[0];
  const baseZ = base?.z ?? 0;
  const judged = results.map((result) => {
    const diffMm = thousandths(result.z - baseZ);
    const state: ScrewState =
      result === base ? 'base' : Math.abs(diffMm) <= toleranceMm ? 'level' : 'turn';
    return { id: result.id, state, diffMm };
  });
  const name = (id: string) => {
    const screw = screws.find((candidate) => candidate.id === id);
    return screw === undefined ? id : screwPlace(screw, bed);
  };
  const turns = results.filter((_, index) => judged[index]?.state === 'turn');
  const of = judged.filter((screw) => screw.state !== 'base').length;
  const tolerance = `${thousandths(toleranceMm)} mm`;
  const message =
    turns.length === 0
      ? `all level within ${tolerance}`
      : `${turns.map((result) => `${name(result.id)} ${result.sign} ${result.adjust}`).join(', ')}; ${turns.length} of ${of} out of ${tolerance}`;
  return {
    screws: judged,
    out: turns.length,
    of,
    maxDiffMm: judged.reduce((max, screw) => Math.max(max, Math.abs(screw.diffMm)), 0),
    message,
  };
}

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
/**
 * A probe's touch on the console: `probe at X,Y is z=Z` in older Klipper, `probe: at X,Y bed will
 * contact at z=Z` since 2025, either behind Klipper's `// `.
 */
const PROBE_LINE = new RegExp(
  `^(?:// )?probe:? at ${NUMBER},${NUMBER} (?:is|bed will contact at) z=`,
);

/** Where the probe touched the bed, from a console line; null for any other line (bed screws 1.4). */
export function probedAt(line: string): { x: number; y: number } | null {
  const match = PROBE_LINE.exec(line.trim());
  if (match === null) return null;
  return { x: Number(match[1]), y: Number(match[2]) };
}
