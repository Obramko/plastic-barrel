import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

/** The plates a printer can print, with what stands in the way of a start. */
export type PrinterPlates =
  paths['/api/printers/{id}/plates']['get']['responses'][200]['content']['application/json'];
export type PlateChoice = PrinterPlates['printable'][number];
/** A plate this printer does not take, with its own reasons. */
export type RefusedPlate = PrinterPlates['refused'][number];
/** Where a file's objects pass the printer's bed; null when no edge says it. */
export type BedOverrun = RefusedPlate['bedOverrun'];
/** What the start dialog shows. */
export type StartPreview =
  paths['/api/printers/{id}/start-preview']['get']['responses'][200]['content']['application/json'];
export type AllocationLine = StartPreview['allocation'][number];
export type PreviewBatch = StartPreview['batches'][number];
/** The body of `POST /api/printers/{id}/print`. */
export type StartBody = NonNullable<
  paths['/api/printers/{id}/print']['post']['requestBody']
>['content']['application/json'];
/** A print run as `GET /api/print-runs` lists it. */
export type PrintRun =
  paths['/api/print-runs']['get']['responses'][200]['content']['application/json'][number];

export const PRINT_START_KEY = ['print-start'] as const;
export const PRINT_RUNS_KEY = ['print-runs'] as const;
/** Upload reports from the event stream, by run; apart from the runs, which invalidate often. */
export const UPLOAD_REPORTS_KEY = ['print-run-uploads'] as const;

async function read<T>(
  request: string,
  call: Promise<{ data?: T; response: Response }>,
): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new ApiError(request, response.status);
  return data;
}

export function printerPlatesQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: [...PRINT_START_KEY, printerId, 'plates'],
    queryFn: () =>
      read(
        'GET /api/printers/{id}/plates',
        api.GET('/api/printers/{id}/plates', { params: { path: { id: printerId } } }),
      ),
  });
}

/** The preview of a version (`versionId`) or of a file on the printer (`path`). */
export function startPreviewQuery(
  api: Api,
  printerId: string,
  target: { versionId: string; orderId?: string; spools?: string } | { path: string },
) {
  return queryOptions({
    queryKey: [...PRINT_START_KEY, printerId, 'preview', target],
    queryFn: () =>
      read(
        'GET /api/printers/{id}/start-preview',
        api.GET('/api/printers/{id}/start-preview', {
          params: { path: { id: printerId }, query: target },
        }),
      ),
  });
}

/** Answers the new run's id, or the code the server refused with. */
export type PlatePrinter =
  paths['/api/plates/{id}/printers']['get']['responses'][200]['content']['application/json']['printers'][number];

/** Every printer for a plate, those that can print it first. */
export function platePrintersQuery(api: Api, plateId: string) {
  return queryOptions({
    queryKey: [...PRINT_START_KEY, 'plate', plateId],
    queryFn: () =>
      read(
        'GET /api/plates/{id}/printers',
        api.GET('/api/plates/{id}/printers', { params: { path: { id: plateId } } }),
      ),
  });
}

export async function startPrint(
  api: Api,
  printerId: string,
  body: StartBody,
): Promise<{ runId: string } | { refused: string }> {
  const { data, error } = await api.POST('/api/printers/{id}/print', {
    params: { path: { id: printerId } },
    body,
  });
  if (data !== undefined) return data;
  return { refused: (error as { code?: string } | undefined)?.code ?? 'unknown' };
}

export function openRunsQuery(api: Api) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, 'open'],
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { open: true } } }),
      ),
  });
}

/** Runs of a batch or a plate, newest first; a run's own events bring them up to date. */
export function runsQuery(api: Api, filter: { batchId: string } | { plateId: string }) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, filter],
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { ...filter, limit: 50 } } }),
      ),
  });
}

/** A printer's last runs, newest first. */
export function printerRunsQuery(api: Api, printerId: string, limit: number) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, printerId, limit],
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { printerId, limit } } }),
      ),
  });
}

export async function cancelRun(api: Api, runId: string): Promise<boolean> {
  const { response } = await api.POST('/api/print-runs/{id}/cancel', {
    params: { path: { id: runId } },
  });
  return response.ok;
}

export async function resolveRun(api: Api, runId: string, printing: boolean): Promise<boolean> {
  const { response } = await api.POST('/api/print-runs/{id}/resolve', {
    params: { path: { id: runId } },
    body: { printing },
  });
  return response.ok;
}
