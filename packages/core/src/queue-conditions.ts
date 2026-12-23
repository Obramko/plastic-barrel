/**
 * A queue's conditions as a tree of AND, OR and NOT (queue condition groups spec): one root group,
 * groups and conditions nested to any depth, NOT on any node.
 */
import { addDays, localDate } from './local-time.ts';
import type { DecideLocation, DecidePrinter } from './player/model.ts';
import {
  type Here,
  hereAt,
  lineHolds,
  type QueueShift,
  SHIFT_LINES,
  type ShiftLine,
} from './player/shift.ts';
import type { QueueEnds } from './queues.ts';
import { listedPeople, type Team } from './teams.ts';

/** The conditions a tree may hold, one leaf each. */
export const CONDITION_KINDS = [
  'here',
  'away',
  'spoolLasts',
  'days',
  'window',
  'only',
  'notOnly',
  'someOf',
  'noneOf',
] as const;

export type ConditionKind = (typeof CONDITION_KINDS)[number];

/** A condition: one leaf of the tree with its own NOT and its value. */
export type ConditionLeaf =
  | { type: 'here' | 'away' | 'spoolLasts'; not: boolean }
  /** The ticked days, 1 Monday to 7 Sunday, in the location's zone. */
  | { type: 'days'; not: boolean; days: number[] }
  /** Prints start at `from` or later and end at `to` or earlier; either may be null. */
  | { type: 'window'; not: boolean; from: Date | null; to: Date | null }
  /** A line of who is on shift, with its people by user id and its teams (teams spec). */
  | { type: ShiftLine; not: boolean; userIds: string[]; teamIds?: string[] };

/** A group: its children joined by AND or OR, turned over by NOT. */
export interface ConditionGroup {
  type: 'group';
  op: 'and' | 'or';
  not: boolean;
  children: ConditionNode[];
}

export type ConditionNode = ConditionGroup | ConditionLeaf;

/**
 * The result of a node for one plate, after its NOT, with its children's results in the same order.
 * A who-is-on-shift leaf carries who is there, for its clause.
 */
export interface ConditionResult {
  pass: boolean;
  children?: ConditionResult[];
  here?: Here;
}

/** One plate on one printer at one location, as the player checks it. */
export interface ConditionContext {
  plateId: string;
  printAt: Date;
  endsAt: Date;
  readyAt: Date;
  location: DecideLocation | undefined;
  printer: Pick<DecidePrinter, 'runouts'>;
  /** The teams the queue's tree names, with their people now. */
  teams: readonly Team[];
}

/** The limits of a tree (spec "Data and API"). */
export const MAX_CONDITION_NODES = 50;
export const MAX_CONDITION_DEPTH = 8;

export type ConditionsError = 'too_many' | 'bad_window' | 'bad_condition';

/** A tree with no conditions: an empty root AND, which passes every plate. */
export function emptyConditions(): ConditionGroup {
  return { type: 'group', op: 'and', not: false, children: [] };
}

/** Every node of the tree is checked, so ticks and crosses can be shown on all of them. */
export function evaluateConditions(node: ConditionNode, ctx: ConditionContext): ConditionResult {
  if (node.type === 'group') {
    const children = node.children.map((child) => evaluateConditions(child, ctx));
    const held =
      children.length === 0 ||
      (node.op === 'and' ? children.every((c) => c.pass) : children.some((c) => c.pass));
    return { pass: held !== node.not, children };
  }
  const { held, here } = leafHolds(node, ctx);
  return here === undefined ? { pass: held !== node.not } : { pass: held !== node.not, here };
}

/** Whether the tree passes, stopping at the first child that settles a group: the player's hot path. */
export function conditionsHold(node: ConditionNode, ctx: ConditionContext): boolean {
  if (node.type === 'group') {
    const held =
      node.op === 'and'
        ? node.children.every((child) => conditionsHold(child, ctx))
        : node.children.length === 0 || node.children.some((child) => conditionsHold(child, ctx));
    return held !== node.not;
  }
  return leafHolds(node, ctx).held !== node.not;
}

/** The ISO weekday, 1 Monday to 7 Sunday, of a calendar day such as `2026-11-28`. */
export function weekdayOf(day: string): number {
  const sunday0 = new Date(`${day}T12:00:00Z`).getUTCDay();
  return sunday0 === 0 ? 7 : sunday0;
}

/** The first local day the print runs on that is not ticked, as `YYYY-MM-DD`; null when all are. */
export function offDay(
  days: readonly number[],
  printAt: Date,
  endsAt: Date,
  zone: string,
): string | null {
  const last = localDate(endsAt, zone);
  for (let day = localDate(printAt, zone); day <= last; day = addDays(day, 1)) {
    if (!days.includes(weekdayOf(day))) return day;
  }
  return null;
}

function leafHolds(leaf: ConditionLeaf, ctx: ConditionContext): { held: boolean; here?: Here } {
  const location = ctx.location;
  const presenceEnd = location?.presenceEnd ?? null;
  switch (leaf.type) {
    case 'here':
      return { held: presenceEnd !== null && ctx.readyAt <= presenceEnd };
    case 'away':
      return { held: presenceEnd === null || ctx.readyAt > presenceEnd };
    case 'spoolLasts': {
      const presence = location?.presence ?? [];
      const held = ctx.printer
        .runouts(ctx.plateId, ctx.printAt, ctx.endsAt)
        .every((runout) =>
          presence.some(
            (w) =>
              w.from.getTime() <= runout.from.getTime() && runout.to.getTime() <= w.to.getTime(),
          ),
        );
      return { held };
    }
    case 'days':
      return { held: offDay(leaf.days, ctx.printAt, ctx.endsAt, location?.zone ?? 'UTC') === null };
    case 'window':
      return {
        held:
          (leaf.from === null || ctx.printAt.getTime() >= leaf.from.getTime()) &&
          (leaf.to === null || ctx.endsAt.getTime() <= leaf.to.getTime()),
      };
    default: {
      const here = hereAt(location?.people ?? [], ctx.readyAt);
      return { held: lineHolds(leaf.type, listedPeople(leaf, ctx.teams), here), here };
    }
  }
}

/** The fields a queue had before the tree. */
export interface LegacyConditions {
  ends: QueueEnds;
  spoolLasts: boolean;
  days?: number[] | null | undefined;
  from?: Date | null | undefined;
  to?: Date | null | undefined;
  shift?: Partial<QueueShift> | undefined;
}

/**
 * The tree for a queue's old fields: one AND group with one condition per field set, in the
 * dialog's order; `ends: any` and empty values give nothing, so the queue decides as before.
 */
export function fromLegacy(legacy: LegacyConditions): ConditionGroup {
  const children: ConditionNode[] = [];
  if (legacy.ends === 'here' || legacy.ends === 'away')
    children.push({ type: legacy.ends, not: false });
  if (legacy.spoolLasts) children.push({ type: 'spoolLasts', not: false });
  if (legacy.days != null && legacy.days.length > 0) {
    children.push({ type: 'days', not: false, days: [...legacy.days] });
  }
  if (legacy.from != null || legacy.to != null) {
    children.push({ type: 'window', not: false, from: legacy.from ?? null, to: legacy.to ?? null });
  }
  for (const line of SHIFT_LINES) {
    const userIds = legacy.shift?.[line] ?? [];
    if (userIds.length > 0) children.push({ type: line, not: false, userIds: [...userIds] });
  }
  return { type: 'group', op: 'and', not: false, children };
}

/** Why a tree cannot be saved, or null: the limits first, then the first bad condition in order. */
export function validateConditions(root: ConditionGroup): ConditionsError | null {
  let nodes = 0;
  let depth = 0;
  let bad: ConditionsError | null = null;
  const visit = (node: ConditionNode, level: number) => {
    nodes += 1;
    if (node.type === 'group') {
      depth = Math.max(depth, level);
      for (const child of node.children) visit(child, level + 1);
      return;
    }
    if (bad === null) bad = leafError(node);
  };
  visit(root, 1);
  if (nodes > MAX_CONDITION_NODES || depth > MAX_CONDITION_DEPTH) return 'too_many';
  return bad;
}

function leafError(leaf: ConditionLeaf): ConditionsError | null {
  switch (leaf.type) {
    case 'here':
    case 'away':
    case 'spoolLasts':
      return null;
    case 'days':
      return leaf.days.length === 0 || leaf.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
        ? 'bad_condition'
        : null;
    case 'window':
      if (leaf.from === null && leaf.to === null) return 'bad_condition';
      return leaf.from !== null && leaf.to !== null && leaf.to.getTime() < leaf.from.getTime()
        ? 'bad_window'
        : null;
    default:
      return leaf.userIds.length === 0 && (leaf.teamIds ?? []).length === 0
        ? 'bad_condition'
        : null;
  }
}

/** Whether a tree has an OR group or a NOT anywhere: it then reads with brackets, not " · ". */
export function isPlainAnd(root: ConditionGroup): boolean {
  if (root.op !== 'and' || root.not) return false;
  return root.children.every((child) => child.type !== 'group' && !child.not);
}

/** A condition as JSON: a window's sides as ISO times. */
export type ConditionLeafJson =
  | Exclude<ConditionLeaf, { type: 'window' }>
  | { type: 'window'; not: boolean; from: string | null; to: string | null };

/** A group as JSON, as the database and the API carry it. */
export interface ConditionGroupJson {
  type: 'group';
  op: 'and' | 'or';
  not: boolean;
  children: ConditionNodeJson[];
}

export type ConditionNodeJson = ConditionGroupJson | ConditionLeafJson;

/** The tree as JSON. */
export function conditionsToJson(node: ConditionGroup): ConditionGroupJson;
export function conditionsToJson(node: ConditionNode): ConditionNodeJson;
export function conditionsToJson(node: ConditionNode): ConditionNodeJson {
  if (node.type === 'group') return { ...node, children: node.children.map(conditionsToJson) };
  if (node.type === 'window') {
    return { ...node, from: node.from?.toISOString() ?? null, to: node.to?.toISOString() ?? null };
  }
  if ('userIds' in node) {
    const { teamIds, ...leaf } = node;
    return {
      ...leaf,
      userIds: [...node.userIds],
      ...(teamIds === undefined ? {} : { teamIds: [...teamIds] }),
    };
  }
  return node.type === 'days' ? { ...node, days: [...node.days] } : { ...node };
}

/** The tree from JSON. */
export function conditionsFromJson(node: ConditionGroupJson): ConditionGroup;
export function conditionsFromJson(node: ConditionNodeJson): ConditionNode;
export function conditionsFromJson(node: ConditionNodeJson): ConditionNode {
  if (node.type === 'group') return { ...node, children: node.children.map(conditionsFromJson) };
  if (node.type === 'window') {
    return {
      ...node,
      from: node.from === null ? null : new Date(node.from),
      to: node.to === null ? null : new Date(node.to),
    };
  }
  return { ...node };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string');

const isTime = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));

/**
 * A tree from JSON a client sent, or null when it is not one: every node a group or a condition of
 * a known kind with its value of the right type, nothing else in it. The limits and empty values
 * are `validateConditions`'s.
 */
export function parseConditions(value: unknown): ConditionGroup | null {
  const node = parseNode(value, 0);
  return node !== null && node.type === 'group' ? node : null;
}

function parseNode(value: unknown, depth: number): ConditionNode | null {
  if (!isObject(value) || typeof value.not !== 'boolean' || depth > MAX_CONDITION_DEPTH)
    return null;
  const keys = Object.keys(value).sort().join(',');
  const not = value.not;
  switch (value.type) {
    case 'group': {
      if (keys !== 'children,not,op,type' || (value.op !== 'and' && value.op !== 'or')) return null;
      if (!Array.isArray(value.children) || value.children.length > MAX_CONDITION_NODES)
        return null;
      const children = value.children.map((child) => parseNode(child, depth + 1));
      if (children.some((child) => child === null)) return null;
      return { type: 'group', op: value.op, not, children: children as ConditionNode[] };
    }
    case 'here':
    case 'away':
    case 'spoolLasts':
      return keys === 'not,type' ? { type: value.type, not } : null;
    case 'days':
      return keys === 'days,not,type' &&
        Array.isArray(value.days) &&
        value.days.every((day) => typeof day === 'number')
        ? { type: 'days', not, days: [...new Set(value.days as number[])].sort((a, b) => a - b) }
        : null;
    case 'window':
      return keys === 'from,not,to,type' && isTime(value.from) && isTime(value.to)
        ? {
            type: 'window',
            not,
            from: value.from === null ? null : new Date(value.from),
            to: value.to === null ? null : new Date(value.to),
          }
        : null;
    case 'only':
    case 'notOnly':
    case 'someOf':
    case 'noneOf': {
      if (keys !== 'not,type,userIds' && keys !== 'not,teamIds,type,userIds') return null;
      const teamIds = value.teamIds ?? [];
      if (!isIds(value.userIds) || !isIds(teamIds)) return null;
      return {
        type: value.type,
        not,
        userIds: [...new Set(value.userIds)],
        ...(teamIds.length === 0 ? {} : { teamIds: [...new Set(teamIds)] }),
      };
    }
    default:
      return null;
  }
}
