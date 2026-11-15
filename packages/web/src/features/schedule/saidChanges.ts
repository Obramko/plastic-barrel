import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery } from '@tanstack/react-query';
import { ApiError, useApi } from '../../app/api.ts';
import { localDay } from './ExceptionsList.tsx';

/** A change of presence said in the last 24 hours, with who said it. */
export type SaidChange =
  paths['/api/presence/changes']['get']['responses'][200]['content']['application/json'][number];

/**
 * The changes said about a person at a location in the last day, yours without `userId`. The key
 * starts like the presence one, so a change said anywhere refreshes it.
 */
export function useSaidChanges(locationId: string, userId?: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['presence', locationId, 'changes', userId ?? 'me'],
    enabled,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/presence/changes', {
        params: { query: { locationId, ...(userId === undefined ? {} : { userId }) } },
      });
      if (data === undefined) throw new ApiError('GET /api/presence/changes', response.status);
      return data;
    },
  });
}

/** "21:30" in `zone`. */
export function clockIn(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/**
 * What a change says, in a few words with its times in `zone`: "Leaving at 18:00", "Not coming
 * Tue, Oct 27 00:00 – Wed, Oct 28 00:00". A time on another day than `now` names its day.
 */
export function useChangeText(zone: string, now: Date): (change: SaidChange) => string {
  const { i18n, t } = useLingui();
  const today = localDay(now, zone);
  const when = (iso: string | undefined) => {
    const at = new Date(iso ?? '');
    const hhmm = clockIn(at, zone);
    if (localDay(at, zone) === today) return hhmm;
    const day = i18n.date(at, { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone });
    return `${day} ${hhmm}`;
  };
  return (change) => {
    const from = change.from === undefined ? '' : when(change.from);
    const to = change.to === undefined ? '' : when(change.to);
    switch (change.kind) {
      case 'stay_until': {
        const until = when(change.until);
        return t`Staying until ${until}`;
      }
      case 'leave_at': {
        const at = when(change.at);
        return t`Leaving at ${at}`;
      }
      case 'busy': {
        const at = when(change.at);
        return t`Busy from ${at}`;
      }
      case 'free':
        return t`Has time ${from} – ${to}`;
      case 'coming':
        return t`Coming ${from} – ${to}`;
      case 'not_coming': {
        // Said from the moment it was said: a break or leaving for a while, "away until".
        const fromNow =
          Math.abs(Date.parse(change.from ?? '') - Date.parse(change.saidAt)) < 60_000;
        return fromNow ? t`Away until ${to}` : t`Not coming ${from} – ${to}`;
      }
    }
  };
}
