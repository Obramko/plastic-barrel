import { useLingui } from '@lingui/react/macro';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, type ClearingHold, useApi } from './api.ts';
import { useNow } from './clock.ts';
import { useDates } from './dates.ts';
import { can, useMe } from './session.ts';

export const HOLD_KEY = ['hold'] as const;

export function holdQuery(api: Api) {
  return queryOptions({
    queryKey: HOLD_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/hold');
      if (data === undefined) throw new ApiError('GET /api/hold', response.status);
      return data;
    },
  });
}

/**
 * The clearing hold in force (spec 4.2.15), or null: as the server last said, kept live by the
 * event stream, and gone once its end time has passed even before the server says so. Null too
 * while it loads and for someone who cannot see printers.
 */
export function useHold(): ClearingHold | null {
  const me = useMe().data;
  const allowed = me != null && can(me, 'printers.view');
  const query = useQuery({ ...holdQuery(useApi()), enabled: allowed });
  const now = useNow();
  const hold = allowed ? (query.data?.hold ?? null) : null;
  if (hold?.endsAt != null && Date.parse(hold.endsAt) <= now.getTime()) return null;
  return hold;
}

/** "17:00" on the day of `now`, "Tue 17:00" on another day, in the user's time zone. */
export function useHoldEnd(): (endsAt: string, now: Date) => string {
  const dates = useDates();
  return (endsAt, now) => {
    const at = new Date(endsAt);
    if (dates.day(at) === dates.day(now)) return dates.time(at);
    return dates.format(at, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  };
}

/** "Clearing on hold until 17:00: visitors on site", or without the time for an open-ended hold. */
export function useHoldSummary(): (hold: ClearingHold, now: Date) => string {
  const { t } = useLingui();
  const end = useHoldEnd();
  return (hold, now) => {
    const { note } = hold;
    if (hold.endsAt === null) return t`Clearing on hold: ${note}`;
    const until = end(hold.endsAt, now);
    return t`Clearing on hold until ${until}: ${note}`;
  };
}
