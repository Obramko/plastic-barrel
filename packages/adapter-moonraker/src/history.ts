import type { HistoryJob, HistoryJobStatus } from '@plastic-barrel/core';
import { RpcError } from './rpc.ts';

/** How many jobs one `server.history.list` request asks for; Moonraker's own default. */
const HISTORY_PAGE = 50;

/** A printer that never ends its list is given up on after this many requests (10,000 jobs). */
const HISTORY_MAX_PAGES = 200;

const KNOWN_STATUSES: ReadonlySet<string> = new Set<Exclude<HistoryJobStatus, 'unknown'>>([
  'in_progress',
  'completed',
  'cancelled',
  'error',
  'klippy_shutdown',
  'klippy_disconnect',
  'interrupted',
  'server_exit',
]);

/** Unix seconds as Moonraker writes them, with fractions, as a date. */
function dateFromSeconds(value: unknown): Date | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? new Date(Math.round(value * 1000))
    : null;
}

/** Seconds Moonraker counted, as whole seconds; null when missing or not a duration. */
function seconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

/**
 * One entry of `server.history.list`. An entry without an id, a file or a start is dropped. A status
 * this code does not know, such as one a later Moonraker adds, reads as `unknown`.
 */
export function historyJobFrom(entry: unknown): HistoryJob | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const {
    job_id: jobId,
    filename,
    status,
    start_time: start,
    end_time: end,
    print_duration: printDuration,
  } = entry as Record<string, unknown>;
  const startedAt = dateFromSeconds(start);
  if (typeof jobId !== 'string' || typeof filename !== 'string' || startedAt === null) return null;
  return {
    jobId,
    filename,
    status:
      typeof status === 'string' && KNOWN_STATUSES.has(status)
        ? (status as HistoryJobStatus)
        : 'unknown',
    startedAt,
    endedAt: dateFromSeconds(end),
    printDurationS: seconds(printDuration),
  };
}

/**
 * Pages through `server.history.list` for the jobs that started after `since`, oldest first, until a
 * page comes back short. Null when Moonraker does not know the method, which is how it answers
 * without the history component. Any other failure rejects, as does a page that is not a list and a
 * printer whose list never ends.
 */
export async function readHistorySince(
  call: (params: Record<string, unknown>) => Promise<unknown>,
  since: Date,
): Promise<HistoryJob[] | null> {
  const jobs: HistoryJob[] = [];
  for (let page = 0; page < HISTORY_MAX_PAGES; page++) {
    let answer: unknown;
    try {
      answer = await call({
        since: since.getTime() / 1000,
        order: 'asc',
        start: page * HISTORY_PAGE,
        limit: HISTORY_PAGE,
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === -32601) return null;
      throw error;
    }
    const entries = (answer as { jobs?: unknown } | null)?.jobs;
    if (!Array.isArray(entries))
      throw new Error('server.history.list did not answer a list of jobs');
    for (const entry of entries) {
      const job = historyJobFrom(entry);
      if (job !== null) jobs.push(job);
    }
    if (entries.length < HISTORY_PAGE) return jobs;
  }
  throw new Error(`server.history.list went on after ${HISTORY_MAX_PAGES} pages`);
}
