import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';
import { secondsUntil, useTimeText } from '../farm/time.ts';

/** When something was last used, such as an API token: "Used 5 min ago", or "Never used". */
export function useLastUsed(): (lastUsedAt: string | null, now: Date) => string {
  const { t } = useLingui();
  const time = useTimeText();
  const dates = useDates();
  return (lastUsedAt, now) => {
    if (lastUsedAt === null) return t`Never used`;
    const at = new Date(lastUsedAt);
    const ago = -secondsUntil(at, now);
    if (ago < 60) return t`Used just now`;
    if (ago < 24 * 60 * 60) {
      const duration = time.duration(ago);
      return t`Used ${duration} ago`;
    }
    const date = dates.format(at, { day: 'numeric', month: 'short', year: 'numeric' });
    return t`Used on ${date}`;
  };
}
