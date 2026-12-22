import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import type { Api } from '../../app/api.ts';
import type { StatsPeriod } from '../condition/queries.ts';
import { PRINT_RUNS_KEY, Refused, read } from '../printing/queries.ts';
import type { RejectReasonView } from '../printing/rejectReasons.tsx';

export type RejectStatsView =
  paths['/api/reject-stats']['get']['responses'][200]['content']['application/json'];
export type ReasonCount = RejectStatsView['reasons'][number];
export type RejectGroupView = RejectStatsView['filaments'][number];

/** How many prints the page lists under its tables. */
const LATEST = 20;

/** Under the runs' key, so a changed run refreshes the numbers too. */
export function rejectStatsQuery(api: Api, days: StatsPeriod) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, 'reject-stats', days],
    queryFn: () =>
      read('GET /api/reject-stats', api.GET('/api/reject-stats', { params: { query: { days } } })),
  });
}

export function rejectedRunsQuery(api: Api) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, 'rejected'],
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { rejected: true, limit: LATEST } } }),
      ),
  });
}

/** Makes this the farm's list of reasons and answers it as stored. Throws `Refused`. */
export async function saveRejectReasons(
  api: Api,
  reasons: Array<{ id?: string; name: string | null }>,
): Promise<RejectReasonView[]> {
  const { data, error } = await api.PUT('/api/reject-reasons', { body: { reasons } });
  if (data !== undefined) return data;
  const { code = null, message = '' } = (error ?? {}) as { code?: string; message?: string };
  throw new Refused(code, message);
}
