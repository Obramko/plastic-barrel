import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
import { useCalendar } from '../calendar/data.ts';
import type { Queue, QueueEnds } from './queries.ts';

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
 * The conditions of a queue as one line: "Ends while someone is here · spool lasts until people
 * come · only Barsik". The lines of who is on shift come last, two names each and "+2" past them.
 */
export function useConditionsLine(): (
  queue: Pick<Queue, 'ends' | 'spoolLasts' | 'days' | 'from' | 'to' | 'shift'>,
) => string | null {
  const { t } = useLingui();
  const dates = useDates();
  const today = dates.day(useClock().now());
  const operators = useCalendar(today, today).data?.operators ?? [];
  const nameOf = new Map(operators.map((one) => [one.userId, one.username]));
  const people = (ids: string[]) => {
    const named = ids.slice(0, 2).map((id) => nameOf.get(id) ?? t`no account`);
    return ids.length > 2 ? `${named.join(', ')} +${ids.length - 2}` : named.join(', ');
  };
  const when = (at: string) =>
    dates.format(new Date(at), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  const ends: Record<QueueEnds, string | null> = {
    any: null,
    here: t`Ends while someone is here`,
    away: t`Ends without people`,
  };
  return (queue) => {
    const parts = [ends[queue.ends]];
    if (queue.spoolLasts) {
      parts.push(
        parts[0] === null ? t`Spool lasts until people come` : t`spool lasts until people come`,
      );
    }
    if (queue.days != null && queue.days.length > 0) {
      parts.push(
        queue.days
          .map((day) =>
            dates.calendarDay(`2026-11-${String(22 + day).padStart(2, '0')}`, { weekday: 'short' }),
          )
          .join(', '),
      );
    }
    if (queue.from != null && queue.to != null)
      parts.push(`${when(queue.from)} – ${when(queue.to)}`);
    else if (queue.from != null) parts.push(t`from ${when(queue.from)}`);
    else if (queue.to != null) parts.push(t`until ${when(queue.to)}`);
    const shift = queue.shift;
    if (shift !== undefined) {
      if (shift.only.length > 0) parts.push(t`only ${people(shift.only)}`);
      if (shift.notOnly.length > 0) parts.push(t`not only ${people(shift.notOnly)}`);
      if (shift.someOf.length > 0) parts.push(t`someone of ${people(shift.someOf)}`);
      if (shift.noneOf.length > 0) parts.push(t`none of ${people(shift.noneOf)}`);
    }
    const line = parts.filter((part) => part !== null).join(' · ');
    return line === '' ? null : line;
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
