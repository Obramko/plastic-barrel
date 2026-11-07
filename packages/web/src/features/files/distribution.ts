import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import type { UploadReport } from '../printing/uploadRate.ts';

export type PrintersWithFiles =
  paths['/api/plates/{id}/printers-with-files']['get']['responses'][200]['content']['application/json'];
export type PrinterWithFiles = PrintersWithFiles['printers'][number];
export type Distribution = NonNullable<PrintersWithFiles['distribution']>;
export type DistributionTarget = Distribution['targets'][number];

export const DISTRIBUTION_KEY = ['printers-with-files'] as const;
export const RECEIVING_KEY = ['receiving-printers'] as const;

/** How far a file got on its way to a printer, with the reports the speed comes from. */
export interface Receiving {
  sentBytes: number;
  totalBytes: number;
  reports: UploadReport[];
}

export function printersWithFilesQuery(api: Api, plateId: string) {
  return queryOptions({
    queryKey: [...DISTRIBUTION_KEY, plateId],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/plates/{id}/printers-with-files', {
        params: { path: { id: plateId } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/plates/{id}/printers-with-files', response.status);
      }
      return data;
    },
  });
}

/** What the printers get now, by printer; `distribution_changed` keeps it up to date. */
export function useReceiving(): Record<string, Receiving> {
  const api = useApi();
  return (
    useQuery({
      queryKey: RECEIVING_KEY,
      queryFn: async () => {
        const { data, response } = await api.GET('/api/printers/receiving');
        if (data === undefined) throw new ApiError('GET /api/printers/receiving', response.status);
        return Object.fromEntries(
          data.map(({ printerId, sentBytes, totalBytes }) => [
            printerId,
            { sentBytes, totalBytes, reports: [] } satisfies Receiving,
          ]),
        );
      },
    }).data ?? {}
  );
}

/** A report of how far a file got, added to what the printers get now. */
export function withReport(
  receiving: Record<string, Receiving> | undefined,
  printerId: string,
  upload: { sentBytes: number; totalBytes: number },
  at: number,
): Record<string, Receiving> {
  const reports = receiving?.[printerId]?.reports ?? [];
  return {
    ...receiving,
    [printerId]: { ...upload, reports: [...reports, { sentBytes: upload.sentBytes, at }] },
  };
}

/** The printers of a folder, the one that owns it first; a folder of one printer is a group of one. */
export function byFolder(printers: PrinterWithFiles[]): PrinterWithFiles[][] {
  const folders = new Map<string, PrinterWithFiles[]>();
  for (const printer of printers) {
    const group = folders.get(printer.folderOwnerId) ?? [];
    if (printer.id === printer.folderOwnerId) group.unshift(printer);
    else group.push(printer);
    folders.set(printer.folderOwnerId, group);
  }
  return [...folders.values()];
}
