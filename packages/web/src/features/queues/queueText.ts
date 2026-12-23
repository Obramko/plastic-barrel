import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type {
  ConditionGroupJson,
  ConditionLeafJson,
  ConditionNodeJson,
} from '@plastic-barrel/core';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { useCalendar } from '../calendar/data.ts';
import type { Team } from '../calendar/teams.ts';
import type { Queue } from './queries.ts';

/** A queue's name: the one a person gave, or its preset's in the reader's language. */
export function useQueueName(): (queue: Pick<Queue, 'name' | 'preset'>) => string {
  const { t } = useLingui();
  return (queue) => {
    if (queue.name !== null) return queue.name;
    switch (queue.preset) {
      case 'manual':
        return t({ message: 'Manual', context: 'a queue' });
      case 'day':
        return t({ message: 'Day', context: 'a queue' });
      case 'night':
        return t({ message: 'Night', context: 'a queue' });
      case 'rest':
        return t({ message: 'The rest', context: 'a queue' });
      default:
        return '';
    }
  };
}

/**
 * The conditions of a queue as one line (queue condition groups spec): a tree with no OR and no NOT
 * as before, its conditions joined by " · " ("Ends while someone is here · Sat, Sun · only Barsik");
 * any other tree in brackets with "and" and "or", NOT as "not (…)", the root without brackets. People
 * go by two names and "+2" past them.
 */
export function useConditionsLine(): (queue: Pick<Queue, 'conditions' | 'teams'>) => string | null {
  const wordsWith = useConditionWords();
  return (queue) => {
    const words = wordsWith(queue.teams);
    const root = queue.conditions;
    if (root.children.length === 0 && !root.not) return null;
    if (plainAnd(root)) {
      return root.children
        .map((child, index) =>
          words.leaf(child as ConditionLeafJson, index === 0 ? 'first' : 'list'),
        )
        .join(' · ');
    }
    return words.node(root, true);
  };
}

/** Whether a tree is one AND of conditions without NOT: it reads as a list. */
function plainAnd(root: ConditionGroupJson): boolean {
  return (
    root.op === 'and' &&
    !root.not &&
    root.children.every((child) => child.type !== 'group' && !child.not)
  );
}

/** "Sat, Sun", "Mon–Fri": three days in a row or more as a range. */
export function useDayList(): (days: readonly number[]) => string {
  const dates = useDates();
  const name = (day: number) =>
    dates.calendarDay(`2026-11-${String(22 + day).padStart(2, '0')}`, { weekday: 'short' });
  return (days) => {
    const sorted = [...new Set(days)].sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1] === (sorted[j] ?? 0) + 1) j += 1;
      if (j - i >= 2) parts.push(`${name(sorted[i] ?? 1)}–${name(sorted[j] ?? 1)}`);
      else for (let k = i; k <= j; k += 1) parts.push(name(sorted[k] ?? 1));
      i = j + 1;
    }
    return parts.join(', ');
  };
}

/**
 * The words of a tree: `leaf` for one condition, as the first of a list ("Ends while someone is
 * here"), further in a list or inside a tree ("while someone is here"); `node` for a node in the
 * short form, `top` without its brackets. A team reads by its name in `teams`, those the tree names.
 */
export function useConditionWords() {
  const { t } = useLingui();
  const dates = useDates();
  const days = useDayList();
  const today = dates.day(useClock().now());
  const operators = useCalendar(today, today).data?.operators ?? [];
  const nameOf = new Map(operators.map((one) => [one.userId, one.username]));
  const when = (at: string) =>
    dates.format(new Date(at), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  return (teams: readonly Team[]) => {
    /** Teams and people by two names and "+2" past them; a team counts as one. */
    const people = (one: { userIds: string[]; teamIds?: string[] | undefined }) => {
      const listed = [
        ...(one.teamIds ?? []).map((id) => {
          const name = teams.find((team) => team.id === id)?.name;
          return name === undefined ? t`a deleted team` : t`team ${name}`;
        }),
        ...one.userIds.map((id) => nameOf.get(id) ?? t`no account`),
      ];
      const named = listed.slice(0, 2).join(', ');
      return listed.length > 2 ? `${named} +${listed.length - 2}` : named;
    };
    const leaf = (one: ConditionLeafJson, place: 'first' | 'list' | 'tree'): string => {
      switch (one.type) {
        case 'here':
          return place === 'tree' ? t`while someone is here` : t`Ends while someone is here`;
        case 'away':
          return place === 'tree' ? t`without people` : t`Ends without people`;
        case 'spoolLasts':
          return place === 'first'
            ? t`Spool lasts until people come`
            : t`spool lasts until people come`;
        case 'days':
          return days(one.days);
        case 'window':
          if (one.from !== null && one.to !== null) return `${when(one.from)} – ${when(one.to)}`;
          if (one.from !== null) return t`from ${when(one.from)}`;
          return t`until ${when(one.to ?? '')}`;
        case 'only':
          return t`only ${people(one)}`;
        case 'notOnly':
          return t`not only ${people(one)}`;
        case 'someOf':
          return t`someone of ${people(one)}`;
        case 'noneOf':
          return t`none of ${people(one)}`;
      }
    };
    const node = (one: ConditionNodeJson, top = false): string => {
      if (one.type !== 'group') {
        const text = leaf(one, 'tree');
        return one.not ? t`not ${text}` : text;
      }
      const parts = one.children.map((child) => node(child));
      const inner =
        parts.length === 0
          ? t`any plate`
          : parts.join(one.op === 'and' ? ` ${t`and`} ` : ` ${t`or`} `);
      if (one.not) return t`not (${inner})`;
      return top || parts.length <= 1 ? inner : `(${inner})`;
    };
    return { leaf, node };
  };
}

/** A queue's rough end as one line: "Ends ≈ Thu 26 Nov, in 3 days · 61 h of printing". */
export function useEndLine(now: Date): (end: Queue['end']) => string | null {
  const { t } = useLingui();
  const dates = useDates();
  const duration = useDuration();
  return (end) => {
    if (end === null || end === undefined) return null;
    const work =
      end.nights === undefined
        ? t`${duration(end.printS)} of printing`
        : plural(end.plates, { one: '# plate', other: '# plates' });
    if (end.at === null) return t`Ends beyond the presence that is known · ${work}`;
    const at = new Date(end.at);
    const sameDay = dates.day(at) === dates.day(now);
    if (sameDay) return t`Ends ≈ today at ${dates.time(at)} · ${work}`;
    const day = dates.format(at, { weekday: 'short', day: 'numeric', month: 'short' });
    const days = Math.max(1, Math.round((at.getTime() - now.getTime()) / 86_400_000));
    const span =
      end.nights === undefined
        ? plural(days, { one: 'in # day', other: 'in # days' })
        : plural(end.nights, { one: 'in # night', other: 'in # nights' });
    return t`Ends ≈ ${day}, ${span} · ${work}`;
  };
}
