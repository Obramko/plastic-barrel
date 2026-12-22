import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, type UseQueryResult, useQueries } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../../app/api.ts';

/** What happened at a location in a range of time (print history spec). */
export type HistoryData =
  paths['/api/locations/{id}/history']['get']['responses'][200]['content']['application/json'];
export type PastRun = HistoryData['runs'][number];
export type PastCheck = HistoryData['checks'][number];
export type PastOffline = HistoryData['offline'][number];
export type PastRestart = HistoryData['restarts'][number];
export type Past = Pick<HistoryData, 'runs' | 'checks' | 'offline' | 'restarts' | 'presence'>;

/**
 * The past loads in pieces of a week, counted from the epoch, so a piece has the same borders
 * whatever today is and one that is settled can be kept.
 */
export const PIECE_MS = 7 * 86_400_000;

/**
 * The starts of the pieces that hold the time from `from` to `to`, never before `first` nor after
 * `now`. The piece of now is always among them: it says how far the past goes.
 */
export function piecesFor(from: number, to: number, first: number, now: number): number[] {
  const piece = (at: number) => Math.floor(at / PIECE_MS) * PIECE_MS;
  const last = piece(now);
  const pieces: number[] = [];
  for (let at = piece(Math.max(from, first)); at <= Math.min(to, now); at += PIECE_MS) {
    pieces.push(at);
  }
  return pieces.includes(last) ? pieces : [...pieces, last];
}

function historyQuery(api: Api, locationId: string, piece: number) {
  return queryOptions({
    queryKey: ['location-history', locationId, piece],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/locations/{id}/history', {
        params: {
          path: { id: locationId },
          query: {
            from: new Date(piece).toISOString(),
            to: new Date(piece + PIECE_MS).toISOString(),
          },
        },
      });
      if (data === undefined)
        throw new ApiError('GET /api/locations/{id}/history', response.status);
      return data;
    },
    // Nothing in a settled piece changes any more; another one follows the farm like the forecast.
    staleTime: (query) => (query.state.data?.settled === true ? Number.POSITIVE_INFINITY : 0),
    refetchInterval: (query) => (query.state.data?.settled === true ? false : 60_000),
    gcTime: 60 * 60_000,
  });
}

/** The pieces as one past: what reaches over a border is in both pieces, and once here. */
export function mergePieces(pieces: readonly Past[]): Past {
  const once = <T>(lists: T[][], key: (one: T) => string): T[] => [
    ...new Map(lists.flat().map((one) => [key(one), one] as const)).values(),
  ];
  return {
    runs: once(
      pieces.map((piece) => piece.runs),
      (run) => run.runId,
    ),
    checks: once(
      pieces.map((piece) => piece.checks),
      (check) => `${check.printerId} ${check.from}`,
    ),
    offline: once(
      pieces.map((piece) => piece.offline),
      (one) => `${one.printerId} ${one.from}`,
    ),
    restarts: once(
      pieces.map((piece) => piece.restarts),
      (restart) => `${restart.printerId} ${restart.at}`,
    ),
    presence: once(
      pieces.map((piece) => piece.presence),
      (window) => window.from,
    ),
  };
}

export interface History {
  past: Past;
  /** When the location's first print was made; null while unknown and when it has none. */
  oldestAt: string | null;
  /** The pieces that are still on their way, and those that could not be read. */
  loading: number[];
  failed: number[];
}

/** The past of a location around the time from `from` to `to`; nothing is asked while disabled. */
export function useHistory(
  locationId: string,
  range: { from: number; to: number; first: number; now: number } | null,
): History {
  const api = useApi();
  const pieces = range === null ? [] : piecesFor(range.from, range.to, range.first, range.now);
  return useQueries({
    queries: pieces.map((piece) => historyQuery(api, locationId, piece)),
    combine: (results: UseQueryResult<HistoryData>[]): History => {
      const loaded = results.flatMap((result) => (result.data === undefined ? [] : [result.data]));
      const where = (test: (result: UseQueryResult<HistoryData>) => boolean) =>
        pieces.filter((_, index) => {
          const result = results[index];
          return result !== undefined && result.data === undefined && test(result);
        });
      return {
        past: mergePieces(loaded),
        oldestAt: loaded.at(-1)?.oldestAt ?? null,
        loading: where((result) => !result.isError),
        failed: where((result) => result.isError),
      };
    },
  });
}
