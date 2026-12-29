import {
  areaOf,
  type Bed,
  bedOf,
  boundsOf,
  type Clock,
  DEFAULTS,
  faults,
  type Item,
  type Obstacle,
  type Outline,
  obstacle,
  type Placement,
  type Point,
  type ProjectPart,
  place,
  type Refusal,
  refusal,
  type Settings,
  search,
} from 'platenest';
import { compactTurn } from './turns.ts';

/**
 * A compiled `sparrow.wasm`, such as `WebAssembly.compile` gives. TypeScript has its own name for it only with the DOM,
 * which a server lacks.
 */
export type WasmModule = object;

/** A printer's bed as the farm knows it, in the slicer's coordinates. */
export interface FarmBed {
  shape: string;
  width: number;
  depth: number;
  originX: number;
  originY: number;
  maxHeight: number;
  /** The outline of a bed that is not a rectangle. */
  polygon: ReadonlyArray<readonly number[]>;
  /** The area nothing may be printed on; fewer than three points for none. */
  exclude: ReadonlyArray<readonly number[]>;
}

/** A part of the group as the search needs it. */
export interface SearchItem {
  /** With the brim around it. */
  outline: Outline;
  height: number;
  /** The filaments it may print with, from 1. */
  filaments: number[];
  /** Copies in one set. */
  count: number;
}

export interface SearchTask {
  /** The settings the bed prints with. */
  settings: Settings;
  /** The printer's bed as the farm knows it; null for the one of the settings alone. */
  farmBed: FarmBed | null;
  items: SearchItem[];
  spacing: number;
  /** The counts that need a bed. */
  counts: number[];
  /** Looks for more and more sets up to this many; 0 for the counts alone. */
  upTo: number;
  /** The largest layout an earlier search found. */
  known: { sets: number; placements: readonly Placement[] } | null;
  /** Another one tries other layouts. */
  seed: number;
}

/** Why a printer cannot take the group; `part` is the index of the item it is about. */
export type SearchRefusal = { reason: Refusal; part: number } | { reason: Obstacle; part: null };

export type SearchEvent =
  /** The part of the bed that is laid out on, and where its corner is on the slicer's bed. */
  | { kind: 'bed'; bed: Bed; offset: Point }
  | ({ kind: 'refused' } & SearchRefusal)
  | { kind: 'layout'; sets: number; placements: Placement[] }
  /** `dense` is false when the denser search could not run. */
  | { kind: 'end'; dense: boolean };

/** From this share of the project's bed on, the farm's is the same bed measured otherwise. */
const SAME_BED = 0.9;

/**
 * The bed of the settings, cut to the one the farm knows. A half of it, such as a copy mode has, is
 * where the farm says; a whole one that is only a little smaller lies in the middle, where the
 * slicer puts what it centres.
 */
export function bedFor(
  settings: Settings,
  farmBed: FarmBed | null,
): { bed: Bed & { allowed: Point[][]; excluded: Point[][] }; offset: Point } {
  const bed = bedOf(settings);
  if (farmBed === null) return { bed, offset: [0, 0] };
  const corners = (settings.printable_area as string[]).map((text) => text.split('x').map(Number));
  const originX = Math.min(...corners.map(([x]) => x as number));
  const originY = Math.min(...corners.map(([, y]) => y as number));
  const left = farmBed.originX - originX;
  const front = farmBed.originY - originY;
  const whole =
    farmBed.shape === 'rectangle' &&
    farmBed.width >= SAME_BED * bed.width &&
    farmBed.depth >= SAME_BED * bed.depth;
  const x = Math.max(0, whole ? (bed.width - farmBed.width) / 2 : left);
  const y = Math.max(0, whole ? (bed.depth - farmBed.depth) / 2 : front);
  const move = (points: ReadonlyArray<readonly number[]>, dx: number, dy: number) =>
    points.map(([a, b]): Point => [(a as number) - dx, (b as number) - dy]);
  const own = (points: ReadonlyArray<readonly number[]>) => move(points, originX + x, originY + y);
  const height = Math.min(bed.height ?? Number.POSITIVE_INFINITY, farmBed.maxHeight);
  return {
    bed: {
      width: whole
        ? Math.min(bed.width, farmBed.width)
        : Math.min(bed.width, left + farmBed.width) - x,
      depth: whole
        ? Math.min(bed.depth, farmBed.depth)
        : Math.min(bed.depth, front + farmBed.depth) - y,
      height,
      allowed:
        farmBed.shape === 'rectangle'
          ? bed.allowed.map((area) => move(area, x, y))
          : [own(farmBed.polygon)],
      excluded: [
        ...bed.excluded.map((area) => move(area, x, y)),
        ...(farmBed.exclude.length < 3 ? [] : [own(farmBed.exclude)]),
      ],
    },
    offset: [x, y],
  };
}

/** Into how many steps the way to the middle is cut where something may be in it. */
const STEPS = 64;

/** The layout moved as a whole to the middle of the bed, or as near as its excluded areas allow. */
function centred(items: readonly Item[], bed: Bed, placements: Placement[], spacing: number) {
  const boxes = placements.map((placement) =>
    boundsOf(place((items[placement.item] as Item).outline, placement)),
  );
  const middle = (low: 0 | 1, high: 2 | 3) =>
    (Math.min(...boxes.map((box) => box[low])) + Math.max(...boxes.map((box) => box[high]))) / 2;
  const free = (moved: Placement[]) =>
    moved.every((placement) => faults(items, bed, spacing, [placement]).length === 0);
  const towards = (from: Placement[], dx: number, dy: number): Placement[] => {
    if (Math.hypot(dx, dy) < 0.001) return from;
    for (let step = STEPS; step > 0; step--) {
      const part = step / STEPS;
      const moved = from.map((p) => ({ ...p, x: p.x + dx * part, y: p.y + dy * part }));
      if (free(moved)) return moved;
    }
    return from;
  };
  const dx = bed.width / 2 - middle(0, 2);
  const dy = bed.depth / 2 - middle(1, 3);
  const near = towards(placements, dx, dy);
  // What stands in the way of one direction may leave the other open.
  const [before, after] = [placements[0], near[0]];
  if (before === undefined || after === undefined) return near;
  const [leftX, leftY] = [dx - (after.x - before.x), dy - (after.y - before.y)];
  return towards(towards(near, leftX, 0), 0, leftY);
}

/** The parts as they are laid out: each turned by so much before the search turns it further. */
interface Pose {
  set: Item[];
  turns: number[];
}

/**
 * The poses to search in: every part in its smallest box, then as it lies in its project. A search
 * turns by quarter turns only, so what it finds depends on where they start. A part that fits the
 * bed in one of the two only keeps to that one; the first part that fits in neither is refused.
 */
function posesOf(
  items: readonly SearchItem[],
  refusalOf: (outline: Outline, height: number) => Refusal | null,
): Pose[] | { reason: Refusal; part: number } {
  const compact: Pose = { set: [], turns: [] };
  const own: Pose = { set: [], turns: [] };
  for (const [part, { outline, height, count }] of items.entries()) {
    const reason = refusalOf(outline, height);
    const turn = compactTurn(outline);
    const turned = place(outline, { item: 0, x: 0, y: 0, angle: turn });
    const fits = turn !== 0 && refusalOf(turned, height) === null;
    if (reason !== null && !fits) return { reason, part };
    const asIs = { outline, turn: 0 };
    const small = fits ? { outline: turned, turn } : asIs;
    for (const [pose, way] of [
      [compact, small],
      [own, reason === null ? asIs : small],
    ] as const) {
      pose.set.push({ outline: way.outline, count });
      pose.turns.push(way.turn);
    }
  }
  const isSame = compact.turns.every((turn, part) => turn === own.turns[part]);
  return isSame ? [own] : [compact, own];
}

/** The first `sets` sets of a larger layout. */
function take(items: readonly SearchItem[], placements: readonly Placement[], sets: number) {
  const left = items.map(({ count }) => count * sets);
  return placements.filter(
    ({ item }) => (left[item] as number) > 0 && (left[item] as number)-- > 0,
  );
}

/**
 * Finds the beds of one group on one printer. The wanted counts come first, in rows or from the
 * bitmap, which takes about a second; then the largest layout grows by one set at a time, in one
 * pose of the parts after the other. A count neither finds alone is taken out of a larger layout,
 * so every count up to the largest has a bed. Each stands in the middle of the bed.
 *
 * It blocks between two events and belongs in a worker.
 */
export function* layouts(
  task: SearchTask,
  module: WasmModule | null,
  clock: Clock,
): Generator<SearchEvent, void> {
  const { bed } = bedFor(task.settings, task.farmBed);
  for (const event of found(task, module, clock)) {
    if (event.kind !== 'layout') yield event;
    else {
      const placements = centred(task.items, bed, event.placements, task.spacing);
      yield { ...event, placements };
    }
  }
}

function* found(
  task: SearchTask,
  module: WasmModule | null,
  clock: Clock,
): Generator<SearchEvent, void> {
  const { settings, items, spacing } = task;
  const { bed, offset } = bedFor(settings, task.farmBed);
  yield { kind: 'bed', bed, offset };
  // It asks for whole parts of a project and reads only their filaments.
  const parts: ReadonlyArray<Pick<ProjectPart, 'filaments'>> = items;
  const stop = obstacle(settings, parts as readonly ProjectPart[]);
  if (stop !== null) {
    yield { kind: 'refused', reason: stop, part: null };
    return;
  }
  const poses = posesOf(items, (outline, height) =>
    bed.width > 0 && bed.depth > 0
      ? refusal(outline, height, bed, { spacing, rotations: DEFAULTS.rotations })
      : 'too_large',
  );
  if (!Array.isArray(poses)) {
    yield { kind: 'refused', ...poses };
    return;
  }

  const area = items.reduce((sum, { outline, count }) => sum + count * areaOf(outline), 0);
  let best = task.known;
  let open = task.counts.toSorted((a, b) => a - b);

  for (const count of open) {
    if (count * area > bed.width * bed.depth) break;
    for (const pose of poses) {
      const [layout] = searched(pose, null, { from: count, to: count });
      if (layout === undefined) continue;
      yield { kind: 'layout', ...layout };
      open = open.filter((other) => other !== count);
      if (count > (best?.sets ?? 0)) best = layout;
      break;
    }
    // A larger one would fail the same way; the climb below finds it if anything does.
    if (open.includes(count) && count > (best?.sets ?? 0)) break;
  }

  for (const pose of poses) {
    const from = (best?.sets ?? 0) + 1;
    if (from > task.upTo) break;
    for (const layout of searched(pose, module, { from, to: task.upTo })) {
      best = layout;
      yield { kind: 'layout', ...layout };
      yield* smaller(best);
    }
  }
  if (best !== null) yield* smaller(best);
  yield { kind: 'end', dense: module !== null || task.upTo === 0 };

  /** The layouts a search in a pose finds, as turns of the parts in their project. */
  function* searched({ set, turns }: Pose, dense: WasmModule | null, sets: typeof DEFAULTS.sets) {
    const options = { ...DEFAULTS, spacing, seed: task.seed, sets };
    for (const layout of search(dense, set, bed, options, clock)) {
      if (layout === null) continue;
      const placements = layout.placements.map((placement) => ({
        ...placement,
        angle: (placement.angle + (turns[placement.item] as number) + 360) % 360,
      }));
      yield { sets: layout.sets, placements };
    }
  }

  function* smaller(layout: {
    sets: number;
    placements: readonly Placement[];
  }): Generator<SearchEvent> {
    for (const count of open.filter((other) => other < layout.sets)) {
      yield { kind: 'layout', sets: count, placements: take(items, layout.placements, count) };
    }
    open = open.filter((other) => other > layout.sets);
  }
}
