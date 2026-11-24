import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';
import { useDuration } from '../../app/units.ts';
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

/** The conditions of a queue as one line: "Ends while someone is here · spool lasts until people come". */
export function useConditionsLine(): (queue: Pick<Queue, 'ends' | 'spoolLasts'>) => string | null {
  const { t } = useLingui();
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
