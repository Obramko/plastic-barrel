import type { HistoryJob, HistoryJobStatus } from '@plastic-barrel/core';
import { RpcError } from './rpc.ts';

/** How many jobs one `server.history.list` request asks for; Moonraker's own default. */
const HISTORY_PAGE = 50;

/**
 * A printer that never ends its list is given up on after this many requests (100,000 jobs), enough
 * for years of a busy printer's whole history.
 */
const HISTORY_MAX_PAGES = 2000;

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

/** A count Moonraker keeps that cannot be negative; null when missing or not one. */
function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Seconds Moonraker counted, as whole seconds; null when missing or not a duration. */
function seconds(value: unknown): number | null {
  const counted = amount(value);
  return counted === null ? null : Math.round(counted);
}

/**
 * The Spoolman spools of an entry's `auxiliary_data`, as text; null when it has no Spoolman item or
 * its value is no list. An id that is not a whole number, such as Spoolman's null for no spool, is
 * left out.
 */
function spoolIdsFrom(auxiliary: unknown): string[] | null {
  if (!Array.isArray(auxiliary)) return null;
  const item = auxiliary.find(
    (one): one is { value: unknown } =>
      typeof one === 'object' &&
      one !== null &&
      (one as Record<string, unknown>).provider === 'spoolman' &&
      (one as Record<string, unknown>).name === 'spool_ids',
  );
  if (item === undefined || !Array.isArray(item.value)) return null;
  return item.value.filter((id): id is number => Number.isInteger(id)).map((id) => String(id));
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
    filament_used: filamentUsed,
    auxiliary_data: auxiliary,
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
    filamentMm: amount(filamentUsed),
    spoolIds: spoolIdsFrom(auxiliary),
  };
}

/**
 * Pages through `server.history.list` for the jobs that started after `since`, oldest first, until a
 * page comes back short. Null when Moonraker does not know the method, which is how it answers
 * without the history component. Any other failure rejects, as does a page that is not a list and a
 * printer whose list never ends or that answers a page it already gave, as one that ignores `start`.
 */
export async function readHistorySince(
  call: (params: Record<string, unknown>) => Promise<unknown>,
  since: Date,
): Promise<HistoryJob[] | null> {
  const jobs: HistoryJob[] = [];
  let firstOfLastPage: unknown = null;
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
    const first = (entries[0] as { job_id?: unknown } | undefined)?.job_id ?? null;
    if (page > 0 && first !== null && first === firstOfLastPage)
      throw new Error('server.history.list answered the same page again');
    firstOfLastPage = first;
    for (const entry of entries) {
      const job = historyJobFrom(entry);
      if (job !== null) jobs.push(job);
    }
    if (entries.length < HISTORY_PAGE) return jobs;
  }
  throw new Error(`server.history.list went on after ${HISTORY_MAX_PAGES} pages`);
}
