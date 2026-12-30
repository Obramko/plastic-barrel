/**
 * When a spool runs out during a print (main design 4.5.14). A run records how much filament it
 * had extruded at each minute of real printing; the median of a plate version's last complete runs
 * says how long the plate takes from one extrusion to another. The spool's length left, from
 * Spoolman's remaining weight, then places the runout on that curve.
 */

/**
 * The extrusion, in millimetres of the file's filament, after which a run counts as printing: its
 * time zero. Heating, homing and a bed mesh extrude nothing, and a purge line or a prime blob takes
 * about 10 to 30 mm (KAMP's default purge is 30 mm), so 60 mm lies past the purge while the first
 * layer has only just begun.
 */
export const CURVE_START_MM = 60;

/** How often a running print records a point, in seconds of printing. */
export const CURVE_STEP_S = 60;

/** A run that began its record past this extrusion missed its start, as when the manager was down. */
const LATE_START_MM = CURVE_START_MM * 2;

/** How many points the median of several curves is laid on. */
const MEDIAN_STEPS = 200;

/**
 * One point of a run's record: Moonraker's `print_duration` (seconds, pauses left out), its
 * `filament_used` (millimetres of the file's filament, all tools together) and the tool printing
 * then, from 0; null when the printer does not say.
 */
export interface CurvePoint {
  s: number;
  mm: number;
  tool: number | null;
}

/**
 * How a plate uses filament: seconds of printing since time zero at each extrusion, in millimetres
 * of the file's filament, both never decreasing. `totalMm` is the extrusion when the plate ends.
 */
export interface Consumption {
  points: Array<{ s: number; mm: number }>;
  totalMm: number;
}

/** The point a printing job adds to its run's record now, or null when it is not due. */
export function nextCurvePoint(
  points: readonly CurvePoint[],
  job: { state: string; printDurationS: number | null; filamentUsedMm?: number | null },
  activeTool: number | null,
): CurvePoint | null {
  const { printDurationS: s, filamentUsedMm: mm } = job;
  if (job.state !== 'printing' || s === null || mm === null || mm === undefined) return null;
  const last = points.at(-1);
  if (last === undefined) return mm >= CURVE_START_MM ? { s, mm, tool: activeTool } : null;
  if (s - last.s >= CURVE_STEP_S || activeTool !== last.tool) return { s, mm, tool: activeTool };
  return null;
}

/**
 * A tool's extrusion at each point of a record. What a run extrudes between two points belongs to
 * the tool of the first: a change of tool takes a point at once. `tool` null counts every tool.
 */
function toolExtrusion(points: readonly CurvePoint[], tool: number | null): number[] {
  const first = points[0];
  if (first === undefined) return [];
  const own = (p: CurvePoint) => tool === null || (p.tool ?? 0) === tool;
  const extruded = [own(first) ? first.mm : 0];
  for (let i = 1; i < points.length; i += 1) {
    const before = points[i - 1] as CurvePoint;
    const delta = (points[i] as CurvePoint).mm - before.mm;
    extruded.push((extruded[i - 1] as number) + (own(before) ? delta : 0));
  }
  return extruded;
}

/**
 * A tool's consumption from one run's record: time from the record's first point, the extrusion
 * never going back (a retraction is put back by the next move). Null for a record that began late
 * or has no points. `tool` null counts every tool, as for a plate of one slot.
 */
export function consumptionOf(
  points: readonly CurvePoint[],
  tool: number | null,
): Consumption | null {
  const first = points[0];
  if (first === undefined || first.mm > LATE_START_MM) return null;
  const extruded = toolExtrusion(points, tool);
  let top = 0;
  const out = points.map((p, i) => {
    top = Math.max(top, extruded[i] as number);
    return { s: p.s - first.s, mm: top };
  });
  return { points: out, totalMm: top };
}

/** What a tool has extruded in the run so far: its record, plus since the last point when it prints. */
export function usedByTool(
  points: readonly CurvePoint[],
  tool: number | null,
  filamentUsedMm: number,
): number {
  const last = points.at(-1);
  if (last === undefined) return filamentUsedMm;
  const extruded = toolExtrusion(points, tool).at(-1) ?? 0;
  const own = tool === null || (last.tool ?? 0) === tool;
  return extruded + (own ? Math.max(0, filamentUsedMm - last.mm) : 0);
}

/** The first time the curve reaches `mm`; null past its end. */
function firstTimeAt(consumption: Consumption, mm: number): number | null {
  const { points } = consumption;
  const first = points[0];
  if (first === undefined) return null;
  if (mm <= first.mm) return first.s;
  const j = points.findIndex((p) => p.mm >= mm);
  if (j < 1) return null;
  return between(
    points[j - 1] as { s: number; mm: number },
    points[j] as { s: number; mm: number },
    mm,
  );
}

/** The last time the curve still stands at `mm` or below: the end of a stretch the tool waits. */
function lastTimeAt(consumption: Consumption, mm: number): number {
  const { points } = consumption;
  const j = points.findIndex((p) => p.mm > mm);
  if (j === -1) return points.at(-1)?.s ?? 0;
  if (j === 0) return points[0]?.s ?? 0;
  return between(
    points[j - 1] as { s: number; mm: number },
    points[j] as { s: number; mm: number },
    mm,
  );
}

function between(a: { s: number; mm: number }, b: { s: number; mm: number }, mm: number): number {
  if (b.mm === a.mm) return a.s;
  return a.s + ((mm - a.mm) / (b.mm - a.mm)) * (b.s - a.s);
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * The median of several runs' consumption: at each extrusion from 0 to the median total, the median
 * of the times the runs reached it. Null without a curve.
 */
export function medianConsumption(curves: readonly Consumption[]): Consumption | null {
  if (curves.length === 0) return null;
  if (curves.length === 1) return curves[0] as Consumption;
  const totalMm = median(curves.map((curve) => curve.totalMm));
  const points: Array<{ s: number; mm: number }> = [];
  let top = 0;
  for (let step = 0; step <= MEDIAN_STEPS; step += 1) {
    const mm = (totalMm * step) / MEDIAN_STEPS;
    const times = curves.map((curve) => firstTimeAt(curve, mm) ?? curve.points.at(-1)?.s ?? 0);
    top = Math.max(top, median(times));
    points.push({ s: top, mm });
  }
  return { points, totalMm };
}

/**
 * The consumption of a plate no run has finished: the slicer's filament spread evenly over the
 * print time.
 */
export function slicerConsumption(totalMm: number, printS: number): Consumption {
  return {
    points: [
      { s: 0, mm: 0 },
      { s: printS, mm: totalMm },
    ],
    totalMm,
  };
}

/**
 * Millimetres of filament in `grams`: grams over the density (g/cm³, so g per 1000 mm³) times the
 * cross-section of the diameter.
 */
export function spoolLengthMm(grams: number, densityGcm3: number, diameterMm: number): number {
  const area = Math.PI * (diameterMm / 2) ** 2;
  return Math.max(0, grams) / ((densityGcm3 / 1000) * area);
}

/**
 * How wide the runout period is: a share of the whole spool's length (`fullMm`), and at least
 * `minMm`. Spoolman's error is over the whole spool, a few per cent of what it was sold as, so near
 * its end it can be all of what Spoolman says is left.
 */
export interface RunoutSpread {
  share: number;
  minMm: number;
  fullMm: number;
}

/**
 * When the spool runs out, in seconds of printing from now: the period between the low and the high
 * end of the spool's length, `untilEnd` when the high end lies past the plate's end. Null when even
 * the low end lasts the plate.
 *
 * The print stands at `usedMm` of the tool's extrusion; it is placed on the curve there, or, for a
 * tool that waits while others print, where `elapsedS` (print time since time zero) puts it within
 * that wait. `spoolMm` is real filament; the printer's flow multiplier (`extrudeFactor`, M221) makes
 * it last that much less of the file's filament, which `filament_used` counts.
 */
export function runoutWindow(input: {
  consumption: Consumption;
  usedMm: number;
  elapsedS: number;
  spoolMm: number;
  width: RunoutSpread;
  extrudeFactor?: number | null;
}): { fromS: number; toS: number; untilEnd: boolean } | null {
  const { consumption, usedMm, elapsedS, spoolMm, width } = input;
  const factor = flowOf(input.extrudeFactor);
  const half = Math.max(width.share * width.fullMm, width.minMm);
  const lowMm = usedMm + Math.max(0, spoolMm - half) / factor;
  const highMm = usedMm + (spoolMm + half) / factor;
  const lowAt = firstTimeAt(consumption, lowMm);
  if (lowMm >= consumption.totalMm || lowAt === null) return null;
  const now = standsAt(consumption, usedMm, elapsedS);
  const endS = consumption.points.at(-1)?.s ?? 0;
  const untilEnd = highMm >= consumption.totalMm;
  const highAt = untilEnd ? endS : (firstTimeAt(consumption, highMm) ?? endS);
  const fromS = Math.max(0, lowAt - now);
  return { fromS, toS: Math.max(fromS, highAt - now), untilEnd };
}

/**
 * The single moment the spool most likely runs out, in seconds of printing from now, with the input
 * of `runoutWindow`: its length left with `bias`, the usual miss of `runoutBias` as a share of the
 * whole spool, taken into account. Null when that lasts the plate.
 */
export function likelyRunout(input: {
  consumption: Consumption;
  usedMm: number;
  elapsedS: number;
  spoolMm: number;
  fullMm: number;
  bias: number;
  extrudeFactor?: number | null;
}): number | null {
  const { consumption, usedMm, elapsedS, spoolMm, fullMm, bias } = input;
  const endMm = usedMm + Math.max(0, spoolMm + bias * fullMm) / flowOf(input.extrudeFactor);
  const at = firstTimeAt(consumption, endMm);
  if (endMm >= consumption.totalMm || at === null) return null;
  return Math.max(0, at - standsAt(consumption, usedMm, elapsedS));
}

/** The printer's flow multiplier; 1 when it gives none. */
function flowOf(extrudeFactor: number | null | undefined): number {
  return extrudeFactor !== undefined && extrudeFactor !== null && extrudeFactor > 0
    ? extrudeFactor
    : 1;
}

/** Where on the curve the print stands, in seconds since time zero. */
function standsAt(consumption: Consumption, usedMm: number, elapsedS: number): number {
  const from = firstTimeAt(consumption, usedMm) ?? 0;
  return Math.min(Math.max(elapsedS, from), Math.max(from, lastTimeAt(consumption, usedMm)));
}

/**
 * A past prediction checked by a runout: the extrusion of the tool when the run first estimated,
 * the spool's length left then (millimetres of the file's filament), the whole spool's length, and
 * the extrusion at which the filament sensor paused the print. Checks kept before the whole spool was
 * recorded lack `fullMm` and no longer count toward the width.
 */
export interface RunoutCheck {
  filamentId: string | null;
  material: string;
  fromMm: number;
  leftMm: number;
  fullMm?: number | null;
  runoutMm: number;
}

/** With fewer runouts of a filament or a material than this, the default width is used. */
export const RUNOUT_MIN_CHECKS = 3;
/** How many of the latest runouts of a kind the width looks at. */
const RUNOUT_CHECKS_USED = 10;
/**
 * The width without enough history: 5 % of the whole spool either way. Two 3 kg spools that ran on
 * past Spoolman's zero did so by 3 and 4 % of the spool.
 */
export const RUNOUT_DEFAULT_SHARE = 0.05;
/** The narrowest width history may give, as a share of the whole spool. */
const RUNOUT_MIN_SHARE = 0.01;
/**
 * The widest, and the largest miss a runout may have and still count. Spoolman's error over a whole
 * spool is a few per cent; a runout past a quarter of the spool from the prediction came from another
 * spool than the one predicted, swapped without telling the farm, and says nothing of that error.
 */
const RUNOUT_MAX_SHARE = 0.25;
/** From this many runouts on, the largest miss is left out, so one bad runout cannot set the width. */
const RUNOUT_ROBUST_CHECKS = 5;
/**
 * The period is at least this many grams of filament either way: Spoolman counts whole grams, and a
 * spool's own weight is rarely known closer.
 */
export const RUNOUT_MIN_WIDTH_G = 10;

/**
 * How wide to make the period for a spool, from the latest ten runouts of the same filament, else of
 * the same material. A runout counts when its check knows the whole spool, and its miss, the length
 * the spool really gave less the length predicted, is at most 25 % of that spool: a larger miss came
 * from another spool. The width is the largest miss, or from five runouts on the second largest, at
 * least 1 %; 5 % with fewer than three runouts of either. `checks` come newest first.
 */
export function runoutWidth(
  checks: readonly RunoutCheck[],
  spool: { filamentId: string | null; material: string },
): { share: number; basis: 'filament' | 'material' | 'default'; checks: number } {
  const { misses, basis } = countedMisses(checks, spool);
  if (basis === null) return { share: RUNOUT_DEFAULT_SHARE, basis: 'default', checks: 0 };
  const sorted = misses.map(Math.abs).sort((a, b) => b - a);
  const miss = (misses.length >= RUNOUT_ROBUST_CHECKS ? sorted[1] : sorted[0]) as number;
  return { share: Math.max(RUNOUT_MIN_SHARE, miss), basis, checks: misses.length };
}

/**
 * The usual miss of the runouts `runoutWidth` counts for a spool, as a share of the whole spool:
 * their median, below 0 when spools give less than predicted. 0 with fewer than three of them.
 */
export function runoutBias(
  checks: readonly RunoutCheck[],
  spool: { filamentId: string | null; material: string },
): number {
  const { misses } = countedMisses(checks, spool);
  return misses.length === 0 ? 0 : median(misses);
}

/**
 * The misses of the latest runouts of the spool's filament, else of its material, with their sign;
 * none, with no `basis`, when neither has `RUNOUT_MIN_CHECKS` that count.
 */
function countedMisses(
  checks: readonly RunoutCheck[],
  spool: { filamentId: string | null; material: string },
): { misses: number[]; basis: 'filament' | 'material' | null } {
  const material = spool.material.trim().toLowerCase();
  const kinds = [
    {
      basis: 'filament' as const,
      of: checks.filter((c) => spool.filamentId !== null && c.filamentId === spool.filamentId),
    },
    {
      basis: 'material' as const,
      of: checks.filter((c) => material !== '' && c.material.trim().toLowerCase() === material),
    },
  ];
  for (const { basis, of } of kinds) {
    const misses = of
      .map(missOf)
      .filter((miss): miss is number => miss !== null && Math.abs(miss) <= RUNOUT_MAX_SHARE)
      .slice(0, RUNOUT_CHECKS_USED);
    if (misses.length >= RUNOUT_MIN_CHECKS) return { misses, basis };
  }
  return { misses: [], basis: null };
}

/**
 * What the spool gave beyond the length predicted, as a share of the whole spool, below 0 when it
 * gave less; null for a check that lacks the whole spool.
 */
function missOf(check: RunoutCheck): number | null {
  const full = check.fullMm ?? 0;
  if (full <= 0) return null;
  return (check.runoutMm - check.fromMm - check.leftMm) / full;
}

/**
 * A spool's measurement error in grams (main design 4.5.16): the runout period's half-width, the
 * share `runoutWidth` gives of the whole spool `wholeG`, at least `RUNOUT_MIN_WIDTH_G`. A spool whose
 * weight left is no more than this may as well be empty.
 */
export function runoutErrorG(
  checks: readonly RunoutCheck[],
  spool: { filamentId: string | null; material: string },
  wholeG: number,
): number {
  return Math.max(RUNOUT_MIN_WIDTH_G, runoutWidth(checks, spool).share * wholeG);
}
