import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';

/** Further ahead than this, an end time also names the day, so "03:23" cannot mean tonight. */
const NAME_DAY_AFTER_MS = 20 * 60 * 60 * 1000;

function isFar(at: Date, now: Date): boolean {
  return at.getTime() - now.getTime() >= NAME_DAY_AFTER_MS;
}

function parts(seconds: number): { hours: number; minutes: number; padded: string } {
  const total = Math.max(0, Math.round(seconds / 60));
  const minutes = total % 60;
  return { hours: Math.floor(total / 60), minutes, padded: String(minutes).padStart(2, '0') };
}

/** Clock times and durations in the app language; clock times in the user's time zone. */
export function useTimeText() {
  const { i18n, t } = useLingui();
  const dates = useDates();
  return {
    /** "23:52", or "Tue 03:23" when it is most of a day away. */
    clock(at: Date, now: Date): string {
      return dates.format(at, {
        ...(isFar(at, now) ? { weekday: 'short' } : {}),
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    },
    /** "Friday" when `at` is most of a day away; null when its time alone cannot mislead. */
    weekday(at: Date, now: Date): string | null {
      return isFar(at, now) ? dates.format(at, { weekday: 'long' }) : null;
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
    /** "45 min", "15 h": a length in whole hours from an hour up. */
    rough(seconds: number): string {
      const hours = Math.round(seconds / 3600);
      return seconds < 3600 ? this.duration(seconds) : t`${hours} h`;
    },
    /** "in 9 min", "in 2 h 15 min". Minutes alone take the plural, which Ukrainian spells out. */
    until(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0
        ? t({ message: plural(minutes, { one: 'in # min', other: 'in # min' }) })
        : t`in ${hours} h ${padded} min`;
    },
    /** "Past estimate by 20 min": how far a print has run past its estimate. */
    pastEstimate(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0
        ? t`Past estimate by ${minutes} min`
        : t`Past estimate by ${hours} h ${padded} min`;
    },
    /** "waiting 12 min": how long a printer has waited for a person. */
    waiting(seconds: number): string {
      const { hours, minutes, padded } = parts(seconds);
      return hours === 0 ? t`waiting ${minutes} min` : t`waiting ${hours} h ${padded} min`;
    },
    /** "Luna, Oreo and Ginger". */
    names(names: string[]): string {
      return new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(names);
    },
  };
}

/** Anything due within a minute counts as now: the server and this device may disagree by seconds. */
export const NOW_WITHIN_S = 60;

/** Seconds from `now` until `at`. */
export function secondsUntil(at: Date, now: Date): number {
  return (at.getTime() - now.getTime()) / 1000;
}
