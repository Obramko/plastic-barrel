import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';

type StatsList =
  paths['/api/printer-stats']['get']['responses'][200]['content']['application/json'];
/** What one printer did: runs, failures and rejects in the period, mileage overall. */
export type PrinterStats = StatsList['items'][number];

/** The periods the page offers, in days. */
export const STATS_PERIODS = [7, 30, 90] as const;
export type StatsPeriod = (typeof STATS_PERIODS)[number];

/** A fallback refresh; new runs come in slowly and the page is seldom left open for long. */
const STATS_REFRESH_MS = 5 * 60_000;

export function printerStatsQuery(api: Api, days: StatsPeriod) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, 'stats', days] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printer-stats', {
        params: { query: { days } },
      });
      if (data === undefined) throw new ApiError('GET printer stats', response.status);
      return new Map(data.items.map((item) => [item.printerId, item]));
    },
    refetchInterval: STATS_REFRESH_MS,
  });
}
