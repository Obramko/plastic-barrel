/**
 * The English words for a queue's tree of conditions (queue condition groups spec): its short form
 * and the clause that says why it held a plate back. The log and the API carry these sentences; the
 * web app has its own words in every language.
 */
import { localDate } from './local-time.ts';
import type { TriedConditions } from './player/model.ts';
import type { Here } from './player/shift.ts';
import {
  type ConditionGroup,
  type ConditionLeaf,
  type ConditionNode,
  type ConditionResult,
  offDay,
  weekdayOf,
} from './queue-conditions.ts';
import { listedPeople, type Team } from './teams.ts';

const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** What a clause needs besides the tree: where and when the plate was tried, and people's names. */
export interface ClauseContext {
  tried: TriedConditions;
  zone: string;
  presenceEnd: Date | null;
  /** People's names by user id and teams' by team id, as `namesWithTeams` gives them. */
  people: ReadonlyMap<string, string>;
  teams: readonly Team[];
}

/** One formatter per time zone: making one costs far more than using it. */
const formats = new Map<string, Intl.DateTimeFormat>();

function format(zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${zone}|${JSON.stringify(options)}`;
  let found = formats.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: zone });
    formats.set(key, found);
  }
  return found;
}

/** "16:40" in the zone. */
export function clockAt(at: Date, zone: string): string {
  return format(zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}

/** "1 December 08:00" in the zone. */
function dayAndTime(at: Date, zone: string): string {
  return `${format(zone, { day: 'numeric', month: 'long' }).format(at)} ${clockAt(at, zone)}`;
}

/** "Mittens", "Mittens and Tom", "Mittens, Tom and Luna". */
export function names(list: readonly string[]): string {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** "Barsik and Murka is", "Barsik and Murka are". */
function are(list: readonly string[]): string {
  return `${names(list)} ${list.length > 1 ? 'are' : 'is'}`;
}

/** "Sat, Sun", "Mon–Fri": three days in a row or more as a range. */
export function dayList(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === (sorted[j] ?? 0) + 1) j += 1;
    const first = SHORT_DAYS[(sorted[i] ?? 1) - 1] ?? '';
    if (j - i >= 2) {
      parts.push(`${first}–${SHORT_DAYS[(sorted[j] ?? 1) - 1]}`);
    } else {
      for (let k = i; k <= j; k += 1) parts.push(SHORT_DAYS[(sorted[k] ?? 1) - 1] ?? '');
    }
    i = j + 1;
  }
  return parts.join(', ');
}

/** The names a condition's sentences look up: people's, and "team Evening" by the team's id. */
export function namesWithTeams(
  people: ReadonlyMap<string, string>,
  teams: readonly Team[],
): ReadonlyMap<string, string> {
  if (teams.length === 0) return people;
  return new Map([...people, ...teams.map(({ id, name }) => [id, `team ${name}`] as const)]);
}

type PeopleLeaf = Extract<ConditionLeaf, { userIds: string[] }>;

/** What a condition lists: its teams, then its people. */
function listedNames(leaf: PeopleLeaf, people: ReadonlyMap<string, string>): string[] {
  return [
    ...(leaf.teamIds ?? []).map((id) => people.get(id) ?? 'a team'),
    ...leaf.userIds.map((id) => people.get(id) ?? 'someone'),
  ];
}

/** The people of a condition: the first two names, then "+2" (queue who is on shift spec). */
function peopleShort(leaf: PeopleLeaf, people: ReadonlyMap<string, string>): string {
  const listed = listedNames(leaf, people);
  if (listed.length <= 2) return names(listed);
  return `${listed.slice(0, 2).join(', ')} +${listed.length - 2}`;
}

function leafShort(leaf: ConditionLeaf, zone: string, people: ReadonlyMap<string, string>): string {
  switch (leaf.type) {
    case 'here':
      return 'while someone is here';
    case 'away':
      return 'without people';
    case 'spoolLasts':
      return 'spool lasts until people come';
    case 'days':
      return dayList(leaf.days);
    case 'window': {
      if (leaf.from !== null && leaf.to !== null) {
        return `from ${dayAndTime(leaf.from, zone)} to ${dayAndTime(leaf.to, zone)}`;
      }
      if (leaf.from !== null) return `from ${dayAndTime(leaf.from, zone)}`;
      return `until ${dayAndTime(leaf.to ?? new Date(0), zone)}`;
    }
    case 'only':
      return `only ${peopleShort(leaf, people)}`;
    case 'notOnly':
      return `not only ${peopleShort(leaf, people)}`;
    case 'someOf':
      return `someone of ${peopleShort(leaf, people)}`;
    case 'noneOf':
      return `none of ${peopleShort(leaf, people)}`;
  }
}

/**
 * A node in one line: groups in brackets with "and" or "or" between their children, NOT as
 * "not (…)"; the node itself without brackets.
 */
export function conditionsShort(
  node: ConditionNode,
  zone: string,
  people: ReadonlyMap<string, string>,
  top = true,
): string {
  if (node.type !== 'group') {
    const text = leafShort(node, zone, people);
    return node.not ? `not ${text}` : text;
  }
  const inner =
    node.children.length === 0
      ? 'any plate'
      : node.children
          .map((child) => conditionsShort(child, zone, people, false))
          .join(node.op === 'and' ? ' and ' : ' or ');
  if (node.not) return `not (${inner})`;
  return top || node.children.length <= 1 ? inner : `(${inner})`;
}

/** Who is here, with "someone else" for working hours that stand for nobody in particular. */
function whoIsHere(here: Here, people: ReadonlyMap<string, string>, but: readonly string[] = []) {
  const list = here.userIds
    .filter((id) => !but.includes(id))
    .map((id) => people.get(id) ?? 'someone');
  if (here.unnamed) list.push('someone else');
  return list;
}

/** Why a condition held a plate back, without the queue's name. */
function failedClause(
  leaf: ConditionLeaf,
  result: ConditionResult,
  ctx: ClauseContext,
  inBranch: boolean,
) {
  const { tried, zone, presenceEnd, people } = ctx;
  const named = (ids: readonly string[]) => ids.map((id) => people.get(id) ?? 'someone');
  const ready = `when a plate is ready at ${clockAt(tried.readyAt, zone)}`;
  const here = result.here ?? { at: null, userIds: [], unnamed: false };
  switch (leaf.type) {
    case 'here':
      return presenceEnd === null
        ? 'nobody is expected for the rest of the day'
        : `no plate ends before people leave at ${clockAt(presenceEnd, zone)}`;
    case 'away':
      return presenceEnd === null
        ? 'nobody is expected for the rest of the day'
        : `every plate ends before people leave at ${clockAt(presenceEnd, zone)}`;
    case 'spoolLasts':
      return 'the spool would run out before people come';
    case 'days': {
      const off = offDay(leaf.days, tried.printAt, tried.endsAt, zone);
      if (off === null) return `it does not print on ${dayList(leaf.days)} only`;
      const day = LONG_DAYS[weekdayOf(off) - 1];
      return off === localDate(tried.printAt, zone) ? `it is ${day}` : `it runs into ${day}`;
    }
    case 'window':
      return leaf.from !== null && tried.printAt.getTime() < leaf.from.getTime()
        ? `it would start before ${dayAndTime(leaf.from, zone)}`
        : `it would end after ${dayAndTime(leaf.to ?? tried.endsAt, zone)}`;
    case 'only': {
      if (here.at === null) return `nobody is known to be here ${ready}`;
      const others = whoIsHere(here, people, listedPeople(leaf, ctx.teams));
      if (others.length === 0) return `nobody is known to be here ${ready}`;
      const time = clockAt(here.at, zone);
      return inBranch
        ? `${are(others)} here too at ${time}`
        : `no plate is ready while only ${names(listedNames(leaf, people))} is here; ${are(others)} here at ${time}`;
    }
    case 'notOnly':
      return `nobody but ${names(listedNames(leaf, people))} is here ${ready}`;
    case 'someOf': {
      const list = listedNames(leaf, people);
      return list.length === 1 && leaf.userIds.length === 1
        ? `${list[0]} is not here ${ready}`
        : `none of ${names(list)} is here ${ready}`;
    }
    case 'noneOf': {
      const listed = listedPeople(leaf, ctx.teams);
      return `${are(named(here.userIds.filter((id) => listed.includes(id))))} here ${ready}`;
    }
  }
}

/** What held when a condition under NOT held a plate back. */
function heldClause(leaf: ConditionLeaf, result: ConditionResult, ctx: ClauseContext) {
  const { tried, zone, presenceEnd, people } = ctx;
  switch (leaf.type) {
    case 'here':
      return `a plate ends before people leave at ${clockAt(presenceEnd ?? tried.endsAt, zone)}`;
    case 'away':
      return presenceEnd === null
        ? 'nobody is expected for the rest of the day'
        : `a plate ends after people leave at ${clockAt(presenceEnd, zone)}`;
    case 'spoolLasts':
      return 'the spool lasts until people come';
    case 'days':
      return `it prints only on ${dayList(leaf.days)}`;
    case 'window':
      return `it would print ${leafShort(leaf, zone, people)}`;
    default: {
      const here = result.here ?? { at: null, userIds: [], unnamed: false };
      const list = whoIsHere(here, people);
      if (here.at === null || list.length === 0) {
        return `nobody is known to be here when a plate is ready at ${clockAt(tried.readyAt, zone)}`;
      }
      return `${leaf.type === 'only' ? 'only ' : ''}${are(list)} here at ${clockAt(here.at, zone)}`;
    }
  }
}

/** At most this many branches of an OR say why, then "+N" (spec "Why a queue was passed over"). */
const MAX_BRANCHES = 3;

/**
 * Why a node held the tried plate back: a failed condition gives its clause, a failed AND the clause
 * of its first failed child, a failed OR a clause per child after the child's short form, a failed
 * NOT what held.
 */
export function failedText(
  node: ConditionNode,
  result: ConditionResult,
  ctx: ClauseContext,
  inBranch = false,
): string {
  if (node.type !== 'group') {
    return node.not ? heldClause(node, result, ctx) : failedClause(node, result, ctx, inBranch);
  }
  if (node.not) return `${conditionsShort({ ...node, not: false }, ctx.zone, ctx.people)} holds`;
  const childResult = (index: number): ConditionResult =>
    result.children?.[index] ?? { pass: false };
  if (node.op === 'and') {
    const index = node.children.findIndex((_, i) => !childResult(i).pass);
    const child = node.children[index];
    return child === undefined
      ? 'its conditions hold no plate'
      : failedText(child, childResult(index), ctx, inBranch);
  }
  const branches = node.children.map(
    (child, i) =>
      `${conditionsShort(child, ctx.zone, ctx.people)} — ${failedText(child, childResult(i), ctx, true)}`,
  );
  const shown = branches.slice(0, MAX_BRANCHES);
  if (branches.length > MAX_BRANCHES) shown.push(`+${branches.length - MAX_BRANCHES}`);
  return shown.join('; ');
}

/**
 * The branch a plate passed through: the first passing child of the topmost OR group on its path,
 * in the short form; null when its path has no OR (spec "Why a plate started").
 */
export function passedBranch(
  root: ConditionGroup,
  result: ConditionResult,
  zone: string,
  people: ReadonlyMap<string, string>,
): string | null {
  const queue: Array<[ConditionNode, ConditionResult | undefined]> = [[root, result]];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [node, nodeResult] = next;
    if (node.type !== 'group' || node.not || nodeResult?.pass !== true) continue;
    if (node.op === 'or') {
      const index = node.children.findIndex((_, i) => nodeResult.children?.[i]?.pass === true);
      const child = node.children[index];
      return child === undefined ? null : conditionsShort(child, zone, people);
    }
    node.children.forEach((child, i) => {
      queue.push([child, nodeResult.children?.[i]]);
    });
  }
  return null;
}
