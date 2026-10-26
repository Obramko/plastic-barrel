import { useLingui } from '@lingui/react/macro';

/** Further ahead than this, an end time also names the day, so "03:23" cannot mean tonight. */
const NAME_DAY_AFTER_MS = 20 * 60 * 60 * 1000;

function parts(seconds: number): { hours: number; minutes: number; padded: string } {
  const total = Math.max(0, Math.round(seconds / 60));
  const minutes = total % 60;
  return { hours: Math.floor(total / 60), minutes, padded: String(minutes).padStart(2, '0') };
}

/** Clock times and durations in the app language. */
export function useTimeText() {
  const { i18n, t } = useLingui();
  return {
    /** "23:52", or "Tue 03:23" when it is most of a day away. */
    clock(at: Date, now: Date): string {
      const far = at.getTime() - now.getTime() >= NAME_DAY_AFTER_MS;
      return i18n.date(at, {
        ...(far ? { weekday: 'short' } : {}),
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    },
    /** "9 min left", "1 h 12 min left". */
    left(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0 ? t`${minutes} min left` : t`${hours} h ${padded} min left`;
    },
    /** "51 min", "4 h 30 min": how long something takes. */
    duration(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0 ? t`${minutes} min` : t`${hours} h ${padded} min`;
    },
    /** "in 9 min", "in 2 h 15 min". */
    until(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0 ? t`in ${minutes} min` : t`in ${hours} h ${padded} min`;
    },
    /** "Luna, Oreo and Ginger". */
    names(names: string[]): string {
      return new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(names);
    },
  };
}

/** Seconds from `now` until `at`. */
export function secondsUntil(at: Date, now: Date): number {
  return (at.getTime() - now.getTime()) / 1000;
}
