import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, type Notification, useApi } from '../../app/api.ts';
import { ARCHIVE_PRINTERS_KEY, NOTIFICATIONS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import type { PrinterLogEntry } from '../printer/HealthPanel.tsx';
import { logKey } from '../printer/logKey.ts';

/** One entry of the archive list (`GET /api/archive/printers`). */
export type ArchivedPrinter =
  paths['/api/archive/printers']['get']['responses'][200]['content']['application/json'][number];
/** One archived printer with what the archive still holds of it. */
export type ArchivedPrinterDetail =
  paths['/api/archive/printers/{id}']['get']['responses'][200]['content']['application/json'];

export { ARCHIVE_PRINTERS_KEY };

/** What archiving one printer would change beyond the printer itself. */
export function archiveCheckKey(id: string) {
  return ['archive', 'check', id] as const;
}

/** The archived printers, the latest archived first. */
export function archivePrintersQuery(api: Api) {
  return queryOptions({
    queryKey: ARCHIVE_PRINTERS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/archive/printers');
      if (data === undefined) throw new ApiError('GET archive printers', response.status);
      return data;
    },
  });
}

/** Under the list's key, so whatever refreshes the list refreshes the open printer too. */
export function archivedPrinterQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...ARCHIVE_PRINTERS_KEY, id] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/archive/printers/{id}', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET archived printer', response.status);
      return data;
    },
  });
}

/** The notifications about one printer, newest first. */
export function printerNotificationsQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, 'printer', printerId] as const,
    queryFn: async (): Promise<Notification[]> => {
      const { data, response } = await api.GET('/api/notifications', {
        params: { query: { printerId, limit: 20 } },
      });
      if (data === undefined) throw new ApiError('GET printer notifications', response.status);
      return data;
    },
  });
}

/**
 * The ids of the archived printers, for a screen that names printers and should say which have left
 * the farm. Empty while the list loads or when it cannot be read.
 */
export function useArchivedPrinterIds(): ReadonlySet<string> {
  const api = useApi();
  const me = useMe().data;
  const list = useQuery({
    ...archivePrintersQuery(api),
    enabled: me != null && can(me, 'printers.view'),
  });
  return new Set(list.data?.map((printer) => printer.id));
}

/** The most the server gives in one page of a log. */
const LOG_PAGE = 200;

/** Every entry of a printer's log, newest first: page after page until the server has no more. */
export function fullLogQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...logKey(printerId), 'all'] as const,
    // An archived printer's log no longer grows.
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async (): Promise<PrinterLogEntry[]> => {
      const all: PrinterLogEntry[] = [];
      for (;;) {
        const before = all.at(-1)?.id;
        const { data, response } = await api.GET('/api/printers/{id}/log', {
          params: {
            path: { id: printerId },
            query: { limit: LOG_PAGE, ...(before === undefined ? {} : { before }) },
          },
        });
        if (data === undefined) throw new ApiError('GET log', response.status);
        all.push(...data);
        if (data.length < LOG_PAGE) return all;
      }
    },
  });
}
