import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { listedPeople } from '@plastic-barrel/core';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useCalendar } from '../calendar/data.ts';
import { useTimeText } from '../farm/time.ts';
import { useProfileNames } from '../production/profileNames.ts';
import { useConditionWords, useDayList, useQueueName } from '../queues/queueText.ts';
import type { Decision, PassedOver, StartDecision } from './queries.ts';

/** "Wand handles x10", or "a plate that left the catalog" when the plate is gone. */
export function usePlateName(): (name: string | null) => string {
  const { t } = useLingui();
  return (name) => name ?? t`a plate that left the catalog`;
}

/** "Mittens", "Mittens and Tom", "Mittens, Tom and Luna". */
function useNames(): (names: string[]) => string {
  const { t } = useLingui();
  return (names) => {
    if (names.length <= 1) return names.join('');
    const head = names.slice(0, -1).join(', ');
    const last = names.at(-1) ?? '';
    return t`${head} and ${last}`;
  };
}

/**
 * A cleared printer that waits for the rest of its visit (rethink spec 7.3a): "Chooses its plate
 * together with Murka and Barsik, by 12:07". Null for any other decision.
 */
function useTogether(): (decision: Decision) => string | null {
  const { t } = useLingui();
  const time = useTimeText();
  const names = useNames();
  return (decision) => {
    const wait = decision.nothing?.why === 'together' ? decision.nothing.together : undefined;
    if (wait === undefined) return null;
    const until = new Date(wait.until);
    const by = time.clock(until, until);
    const others = names(wait.withPrinters.map((printer) => printer.name));
    return t`Chooses its plate together with ${others}, by ${by}`;
  };
}

/**
 * Why the scheduler chose the plate, the half of its sentence after the plate (rethink spec 12.1):
 * "ends at 16:40 with Mittens, in the visit at 16:45". A plate that won for the nearest date of its
 * order says the date first (order dates spec).
 */
export function useStartWhy(): (start: StartDecision, now: Date) => string {
  const { t } = useLingui();
  const time = useTimeText();
  const names = useNames();
  const dates = useDates();
  const byVisit = (start: StartDecision, now: Date) => {
    const ends = time.clock(new Date(start.endsAt), now);
    const visit = time.clock(new Date(start.visitAt ?? start.readyAt), now);
    const others = names(start.withPrinters.map((printer) => printer.name));
    // Another variant of its row dropped out for it while people are here (rethink spec 7.3d).
    const longest = start.others.some(
      (other) =>
        other.rowId === start.rowId &&
        (other.why === 'shorter' || other.why === 'ends_without_people'),
    );
    switch (start.rule) {
      case 'planned_visit':
        if (longest) {
          return others === ''
            ? t`ends at ${ends}, in the visit at ${visit}, the longest that lands in a visit`
            : t`ends at ${ends} with ${others}, in the visit at ${visit}, the longest that lands in a visit`;
        }
        return others === ''
          ? t`ends at ${ends}, in the visit at ${visit}`
          : t`ends at ${ends} with ${others}, in the visit at ${visit}`;
      case 'common_end':
        return longest
          ? t`ends at ${ends}, in one visit with ${others} at ${visit}, the longest while people are here`
          : t`ends at ${ends}, in one visit with ${others} at ${visit}`;
      case 'nearest_visit':
        return longest
          ? t`ends at ${ends}, nearest the visit at ${visit}, the longest while people are here`
          : t`ends at ${ends}, nearest the visit at ${visit}`;
      case 'order':
        if (longest) return t`ends at ${ends}, the longest while people are here`;
        if (start.others.length === 0) return t`ends at ${ends}, the only plate that fits`;
        if (start.others.every((other) => other.why === 'not_for_date')) return t`ends at ${ends}`;
        if (start.others.some((other) => other.why === 'more_kits_made')) {
          return t`ends at ${ends}, the part its order has the fewest kits of`;
        }
        return start.others.every((other) => other.rowId === start.rowId)
          ? t`ends at ${ends}, first in its row`
          : t`ends at ${ends}, first in its group`;
    }
  };
  return (start, now) => {
    const why = byVisit(start, now);
    if (start.lackingBy == null) return why;
    const day = dates.format(new Date(start.lackingBy), { day: 'numeric', month: 'long' });
    return t`makes what the order lacks for ${day} and ${why}`;
  };
}

/** Heads by name, "T0 and T1". */
function useHeadList(): (tools: readonly number[]) => string {
  const { i18n } = useLingui();
  return (tools) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      tools.map((tool) => `T${tool}`),
    );
}

/** Why a printer starts nothing (rethink spec 7.5): "Nothing in its queues fits its white PLA". */
export function useNothingWhy(): (decision: Decision) => string {
  const { t } = useLingui();
  const together = useTogether();
  const headList = useHeadList();
  return (decision) => {
    const spool = decision.nothing?.spool ?? null;
    const waits = together(decision);
    if (waits !== null) return waits;
    switch (decision.nothing?.why) {
      case 'no_queues':
        return t`It looks in no queue.`;
      case 'taken':
        return t`Printers decided before it took what its queues still needed.`;
      case 'paused':
        return t`What its queues hold for it is paused.`;
      case 'no_fit':
        return t`Nothing in its queues fits it.`;
      case 'conditions':
        return t`Nothing in its queues passes their conditions now.`;
      case 'heat':
        return t`Its heaters are on with no print behind them. Nothing starts here until you turn them off.`;
      case 'colour': {
        const emptyTools = decision.nothing.emptyTools ?? [];
        const heads = headList(emptyTools);
        const empty =
          emptyTools.length === 0
            ? null
            : emptyTools.length === 1
              ? t`${heads} is empty: choose a spool or say what is loaded.`
              : t`${heads} are empty: choose their spools or say what is loaded.`;
        if (spool === null) return empty ?? t`Nothing in its queues fits the loaded spool.`;
        const loaded = spool.colour === null ? spool.material : `${spool.colour} ${spool.material}`;
        const unfit = t`Nothing in its queues fits its ${loaded}.`;
        return empty === null ? unfit : `${unfit} ${empty}`;
      }
      default:
        return t`Its queues hold nothing to print.`;
    }
  };
}

/** The plate a queue's conditions held back, with the tree and every node's result. */
export type Tried = NonNullable<PassedOver['tried']>;
type TreeNode = Tried['conditions']['children'][number];
type TreeLeaf = Exclude<TreeNode, { type: 'group' }>;
type PeopleLeaf = Extract<TreeLeaf, { userIds: string[] }>;
export type NodeResult = { pass: boolean; children?: NodeResult[]; here?: Here };
type Here = { at: string | null; userIds: string[]; unnamed: boolean };

/** At most this many branches of an OR say why, then "+N" (queue condition groups spec). */
const MAX_BRANCHES = 3;

/**
 * Why a queue's tree held a plate back, the clause after the queue's name (queue condition groups
 * spec): a failed condition gives its clause, a failed AND the clause of its first failed child, a
 * failed OR a clause per child after the child's short form, a failed NOT what held.
 */
export function useConditionsWhy(): (tried: Tried) => string {
  const { t } = useLingui();
  const dates = useDates();
  const wordsWith = useConditionWords();
  const days = useDayList();
  const today = dates.day(useClock().now());
  const operators = useCalendar(today, today).data?.operators ?? [];
  const nameOf = new Map(operators.map((one) => [one.userId, one.username]));
  const names = (ids: string[], unnamed = false) => {
    const list = ids.map((id) => nameOf.get(id) ?? t`someone`);
    if (unnamed) list.push(t`someone else`);
    return list.join(', ');
  };
  /** Everyone a condition lists, its teams by name first. */
  const listedBy = (leaf: PeopleLeaf, tried: Tried) =>
    [
      ...(leaf.teamIds ?? []).map((id) => {
        const name = tried.teams?.find((team) => team.id === id)?.name;
        return name === undefined ? t`a deleted team` : t`team ${name}`;
      }),
      ...leaf.userIds.map((id) => nameOf.get(id) ?? t`someone`),
    ].join(', ');
  const when = (at: string) =>
    dates.format(new Date(at), {
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  const weekday = (day: string) => dates.calendarDay(day, { weekday: 'long' });
  /** The first day the print runs on that is not ticked, as `YYYY-MM-DD`; null when all are. */
  const offDay = (ticked: number[], tried: Tried): string | null => {
    const from = new Date(tried.printAt).getTime();
    const to = new Date(tried.endsAt).getTime();
    for (let at = from; ; at = Math.min(to, at + 3_600_000)) {
      const day = dates.day(new Date(at));
      const iso = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
      if (!ticked.includes(iso)) return day;
      if (at >= to) return null;
    }
  };
  const failedLeaf = (leaf: TreeLeaf, result: NodeResult, tried: Tried, inBranch: boolean) => {
    const ready = dates.time(new Date(tried.readyAt));
    const here = result.here ?? { at: null, userIds: [], unnamed: false };
    switch (leaf.type) {
      case 'here':
        return t`it would be ready at ${ready}, after people leave`;
      case 'away':
        return t`it would be ready at ${ready}, while someone is here`;
      case 'spoolLasts':
        return t`the spool would run out before people come`;
      case 'days': {
        const off = offDay(leaf.days, tried);
        if (off === null) return t`it does not print on ${days(leaf.days)} only`;
        const day = weekday(off);
        return off === dates.day(new Date(tried.printAt))
          ? t`it is ${day}`
          : t`it runs into ${day}`;
      }
      case 'window': {
        if (leaf.from !== null && new Date(tried.printAt) < new Date(leaf.from)) {
          const from = when(leaf.from);
          return t`it would start before ${from}`;
        }
        const to = when(leaf.to ?? tried.endsAt);
        return t`it would end after ${to}`;
      }
      case 'only': {
        const others = here.userIds.filter(
          (id) => !listedPeople(leaf, tried.teams ?? []).includes(id),
        );
        if (here.at === null || (others.length === 0 && !here.unnamed)) {
          return t`nobody is known to be here when a plate is ready at ${ready}`;
        }
        const who = names(others, here.unnamed);
        const count = others.length + (here.unnamed ? 1 : 0);
        const at = dates.time(new Date(here.at));
        const listed = listedBy(leaf, tried);
        if (inBranch) {
          return plural(count, {
            one: `${who} is here too at ${at}`,
            other: `${who} are here too at ${at}`,
          });
        }
        return plural(count, {
          one: `no plate is ready while only ${listed} is here; ${who} is here at ${at}`,
          other: `no plate is ready while only ${listed} is here; ${who} are here at ${at}`,
        });
      }
      case 'notOnly': {
        const listed = listedBy(leaf, tried);
        return t`nobody but ${listed} is here when a plate is ready at ${ready}`;
      }
      case 'someOf': {
        const listed = listedBy(leaf, tried);
        return plural((leaf.teamIds ?? []).length > 0 ? 2 : leaf.userIds.length, {
          one: `${listed} is not here when a plate is ready at ${ready}`,
          other: `none of ${listed} is here when a plate is ready at ${ready}`,
        });
      }
      case 'noneOf': {
        const there = here.userIds.filter((id) =>
          listedPeople(leaf, tried.teams ?? []).includes(id),
        );
        const who = names(there);
        return plural(there.length, {
          one: `${who} is here when a plate is ready at ${ready}`,
          other: `${who} are here when a plate is ready at ${ready}`,
        });
      }
    }
  };
  const heldLeaf = (leaf: TreeLeaf, result: NodeResult, tried: Tried) => {
    const ready = dates.time(new Date(tried.readyAt));
    switch (leaf.type) {
      case 'here':
        return t`it would be ready at ${ready}, while someone is here`;
      case 'away':
        return t`it would be ready at ${ready}, after people leave`;
      case 'spoolLasts':
        return t`the spool lasts until people come`;
      case 'days': {
        const list = days(leaf.days);
        return t`it prints only on ${list}`;
      }
      case 'window': {
        const window = wordsWith([]).leaf(leaf, 'tree');
        return t`it would print ${window}`;
      }
      default: {
        const here = result.here ?? { at: null, userIds: [], unnamed: false };
        if (here.at === null || (here.userIds.length === 0 && !here.unnamed)) {
          return t`nobody is known to be here when a plate is ready at ${ready}`;
        }
        const who = names(here.userIds, here.unnamed);
        const count = here.userIds.length + (here.unnamed ? 1 : 0);
        const at = dates.time(new Date(here.at));
        if (leaf.type === 'only') {
          return plural(count, {
            one: `only ${who} is here at ${at}`,
            other: `only ${who} are here at ${at}`,
          });
        }
        return plural(count, { one: `${who} is here at ${at}`, other: `${who} are here at ${at}` });
      }
    }
  };
  const failed = (node: TreeNode, result: NodeResult, tried: Tried, inBranch: boolean): string => {
    if (node.type !== 'group') {
      return node.not ? heldLeaf(node, result, tried) : failedLeaf(node, result, tried, inBranch);
    }
    if (node.not) {
      const short = wordsWith(tried.teams ?? []).node({ ...node, not: false }, true);
      return t`${short} holds`;
    }
    const childResult = (index: number): NodeResult => result.children?.[index] ?? { pass: false };
    if (node.op === 'and') {
      const index = node.children.findIndex((_, i) => !childResult(i).pass);
      const child = node.children[index];
      return child === undefined
        ? t`no plate passes its conditions now`
        : failed(child, childResult(index), tried, inBranch);
    }
    const branches = node.children.map(
      (child, i) =>
        `${wordsWith(tried.teams ?? []).node(child, true)} — ${failed(child, childResult(i), tried, true)}`,
    );
    const shown = branches.slice(0, MAX_BRANCHES);
    if (branches.length > MAX_BRANCHES) shown.push(`+${branches.length - MAX_BRANCHES}`);
    return shown.join('; ');
  };
  return (tried) => failed(tried.conditions, tried.result as NodeResult, tried, false);
}

/** A queue passed over, with why: "Night: no plate passes its conditions now". */
export function usePassedOverText(): (passed: PassedOver) => string {
  const { t } = useLingui();
  const queueName = useQueueName();
  const conditionsWhy = useConditionsWhy();
  return (passed) => {
    const name = queueName(passed.queue);
    if (passed.why === 'conditions' && passed.tried !== undefined) {
      const why = conditionsWhy(passed.tried);
      return t`${name}: ${why}`;
    }
    switch (passed.why) {
      case 'empty':
        return t`${name}: nothing to print`;
      case 'no_fit':
        return t`${name}: no plate fits the printer`;
      case 'conditions':
        return t`${name}: no plate passes its conditions now`;
      case 'colour':
        return t`${name}: no row takes the loaded spool`;
      case 'taken':
        return t`${name}: other printers took what it needed`;
      case 'declined':
        return t`${name}: its scheduler gave the printer nothing`;
      case 'paused':
        return t`${name}: paused`;
      case 'filament':
        return t`${name}: a person has to say which filaments suit its plate`;
    }
  };
}

/** The filament profiles without links that make a start wait, each once. */
export function unlinkedProfilesOf(start: StartDecision): Array<{ id: string; name: string }> {
  const names = new Map(
    start.unmappedSlots.map((slot) => [slot.filamentProfileId, slot.filamentProfileName]),
  );
  return [...names].map(([id, name]) => ({ id, name }));
}

/** Why a start waits for a person (rethink spec 10.4), one line each, for the confirmation. */
export function useConfirmationLines(): (start: StartDecision) => string[] {
  const { t } = useLingui();
  const profileNames = useProfileNames();
  return (start) => {
    const unlinked = unlinkedProfilesOf(start);
    const profiles = profileNames(unlinked.map(({ name }) => name));
    const notLinked = (start.notLinkedSlots ?? []).map(
      ({ filamentName, filamentProfileName: profile, tool }) => {
        if (filamentName !== null) {
          return t`${filamentName} is not linked to the filament profile ${profile}; a person confirms the spool.`;
        }
        const head = `T${tool}`;
        return tool === null
          ? t`The filament profile ${profile} is not on the printer’s list of filaments; a person confirms the start. Add it to the list to start such plates without a question.`
          : t`The filament profile ${profile} is not on the list of filaments of ${head}; a person confirms the start. Add it to the list to start such plates without a question.`;
      },
    );
    const lines: Record<StartDecision['awaitsConfirmation'][number], string | string[]> = {
      block: t`After a print block, a person confirms the start.`,
      filament_not_linked:
        notLinked.length > 0
          ? notLinked
          : t`The loaded filament is not linked to the plate’s filament profile; a person confirms the spool.`,
      filament_unmapped:
        unlinked.length === 0
          ? t`The farm does not know which filaments suit the plate’s filament profile. Check that the loaded one does.`
          : t({
              message: plural(unlinked.length, {
                one: `The plate was sliced with the filament profile ${profiles}, and the farm does not know which filaments suit it. Check that the loaded one does.`,
                other: `The plate was sliced with the filament profiles ${profiles}, and the farm does not know which filaments suit them. Check that the loaded ones do.`,
              }),
            }),
      pause_change: t`The plate has a filament change at a pause; someone has to be there.`,
    };
    return start.awaitsConfirmation.flatMap((reason) => lines[reason]);
  };
}

/**
 * Why a start waits for a person in a few words, for a row of "Needs you": "after a print block",
 * "the farm does not know which filaments suit “Tabby PETG 20 December”".
 */
export function useConfirmationShort(): (start: StartDecision) => string {
  const { t } = useLingui();
  const profileNames = useProfileNames();
  return (start) => {
    const unlinked = profileNames(unlinkedProfilesOf(start).map(({ name }) => name));
    const notLinked = (start.notLinkedSlots ?? []).map(
      ({ filamentName: filament, filamentProfileName }) => {
        const profile = profileNames([filamentProfileName]);
        return filament === null
          ? t`${profile} is not on the printer’s list of filaments`
          : t`${filament} is not linked to ${profile}`;
      },
    );
    const words: Record<StartDecision['awaitsConfirmation'][number], string[]> = {
      block: [t`after a print block`],
      filament_not_linked:
        notLinked.length > 0
          ? notLinked
          : [t`the loaded filament is not linked to the plate’s filament profile`],
      filament_unmapped: [
        unlinked === ''
          ? t`the farm does not know which filaments suit the plate’s filament profile`
          : t`the farm does not know which filaments suit ${unlinked}`,
      ],
      pause_change: [t`filament change at a pause`],
    };
    return [...new Set(start.awaitsConfirmation.flatMap((reason) => words[reason]))].join(', ');
  };
}

/**
 * What lets such plates start without a person, a sentence after the reason; null for a start whose
 * reason nobody can settle beforehand, such as a print block.
 */
export function useConfirmationFix(): (start: StartDecision) => string | null {
  const { t } = useLingui();
  return (start) => {
    if (needsLinks(start)) {
      return t`Once the filaments are linked, the farm starts such plates by itself.`;
    }
    return start.awaitsConfirmation.includes('filament_not_linked')
      ? t`Once it is on the list, the farm starts such plates by itself.`
      : null;
  };
}

/** Whether linking filaments to a filament profile lets the start go without a person. */
export function needsLinks(start: StartDecision): boolean {
  return (
    start.awaitsConfirmation.includes('filament_unmapped') ||
    (start.awaitsConfirmation.includes('filament_not_linked') &&
      (start.notLinkedSlots ?? []).every((slot) => slot.filamentName !== null))
  );
}

/**
 * The tile's third line for a printer in auto while the player runs (owner, 24 November): "Next:
 * Feather clips x24 · Day", or in a few words why nothing would start. Null for a printer the
 * scheduler has nothing to say about.
 */
export function useNextLine(): (decision: Decision | undefined) => string | null {
  const { t } = useLingui();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const together = useTogether();
  const headList = useHeadList();
  return (decision) => {
    if (decision === undefined) return null;
    const waits = together(decision);
    if (waits !== null) return waits;
    const start = decision.start;
    if (start !== null) {
      const plate = plateName(start.plateName);
      const queue = queueName(start.queue);
      return t({ context: 'printer tile', message: `Next: ${plate} · ${queue}` });
    }
    const spool = decision.nothing?.spool ?? null;
    switch (decision.nothing?.why) {
      case 'colour': {
        const emptyTools = decision.nothing.emptyTools ?? [];
        const heads = headList(emptyTools);
        if (emptyTools.length === 1)
          return t({ context: 'printer tile', message: `${heads} is empty` });
        if (emptyTools.length > 1)
          return t({ context: 'printer tile', message: `${heads} are empty` });
        if (spool === null)
          return t({ context: 'printer tile', message: 'Nothing fits its spool' });
        const loaded = spool.colour === null ? spool.material : `${spool.colour} ${spool.material}`;
        return t({ context: 'printer tile', message: `Nothing for its ${loaded}` });
      }
      case 'conditions':
        return t({ context: 'printer tile', message: 'Nothing passes the conditions now' });
      case 'no_fit':
        return t({ context: 'printer tile', message: 'Nothing in its queues fits it' });
      case 'heat':
        return t({ context: 'printer tile', message: 'Nothing starts until they are off' });
      case 'no_queues':
        return t({ context: 'printer tile', message: 'No queues' });
      default:
        return t({ context: 'printer tile', message: 'Queues are empty' });
    }
  };
}
