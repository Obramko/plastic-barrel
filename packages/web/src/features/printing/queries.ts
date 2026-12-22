import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError, type PrinterView } from '../../app/api.ts';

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

export async function read<T>(
  request: string,
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (data === undefined) {
    const code = (error as { code?: unknown } | undefined)?.code;
    throw new ApiError(request, response.status, typeof code === 'string' ? code : null);
  }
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

/**
 * The preview of a version (`versionId`), of a file on the printer (`path`) or of a one-off file
 * the farm keeps (`uploadId`).
 */
export function startPreviewQuery(
  api: Api,
  printerId: string,
  target:
    | { versionId: string; orderId?: string; spools?: string }
    | { path: string }
    | { uploadId: string; spools?: string },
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

/**
 * For each printer, the run whose plate waits to be cleared; its id is what a clear names, so a plate
 * that changed meanwhile is not cleared by mistake (M2c R3).
 */
export function waitingRunsQuery(api: Api) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, 'waiting'],
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { waiting: true } } }),
      ),
  });
}

/** One plate a clear names: the printer, the run waiting on it, and what became of its parts. */
export type PlateClearRequest = NonNullable<
  paths['/api/printers/plate-cleared']['post']['requestBody']
>['content']['application/json']['printers'][number];
/** What a clear answers for a plate cleared with `repeat`: the new run, or why none started. */
export type RepeatResult =
  paths['/api/printers/plate-cleared']['post']['responses'][200]['content']['application/json']['repeats'][number];
/** How a plate is cleared: `good` is the plain press. */
export type ClearWay = 'good' | 'all_rejected' | 'some_rejected' | 'repeat';

/**
 * One plate's request: its printer, the run waiting on it (the id a clear names, so a plate that
 * changed meanwhile is not cleared by mistake, M2c R3), and the way it is cleared. A plain press
 * leaves the outcome out, which the server reads as `good`.
 */
export function plateRequest(
  id: string,
  waiting: { id: string } | undefined,
  way:
    | ClearWay
    | { rejects: Record<string, number> }
    | { repair: { reasons: string[]; note: string | null } } = 'good',
): PlateClearRequest {
  const request: PlateClearRequest = waiting === undefined ? { id } : { id, runId: waiting.id };
  if (typeof way === 'object' && 'repair' in way) {
    const { reasons, note } = way.repair;
    return {
      ...request,
      outcome: 'repair_all_rejected',
      reasons,
      ...(note === null ? {} : { note }),
    };
  }
  if (typeof way === 'object') return { ...request, outcome: 'rejects', rejects: way.rejects };
  return way === 'good' ? request : { ...request, outcome: way };
}

/** The answer of a clear: the new views and what each repeat did, or the code it was refused with. */
export type ClearAnswer =
  | { ok: true; printers: PrinterView[]; repeats: RepeatResult[] }
  | { ok: false; code: string | null };

/** Clears these plates, each as its request says; nothing is cleared when the server refuses. */
export async function clearPlates(api: Api, printers: PlateClearRequest[]): Promise<ClearAnswer> {
  const { data, error } = await api.POST('/api/printers/plate-cleared', { body: { printers } });
  if (data !== undefined) return { ok: true, printers: data.printers, repeats: data.repeats };
  const code = (error as { code?: unknown } | undefined)?.code;
  return { ok: false, code: typeof code === 'string' ? code : null };
}

/** Runs of an order or a plate, newest first; a run’s own events bring them up to date. */
export function runsQuery(api: Api, filter: { orderId: string } | { plateId: string }) {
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

/** One run by its id, for a print older than the list beside it. */
export function printRunQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, 'one', id],
    queryFn: () =>
      read(
        'GET /api/print-runs/{id}',
        api.GET('/api/print-runs/{id}', { params: { path: { id } } }),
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

/** The runs that carry a `details` mark, and how many there are: the Needs details page and its badge. */
export const DETAILS_KEY = [...PRINT_RUNS_KEY, 'details'] as const;
export const DETAILS_COUNT_KEY = [...PRINT_RUNS_KEY, 'details-count'] as const;

/** Runs with a mark (`needs_details` or `check_rejects`), as the server lists them; `run_changed` refreshes them. */
export function detailsRunsQuery(api: Api) {
  return queryOptions({
    queryKey: DETAILS_KEY,
    queryFn: () =>
      read(
        'GET /api/print-runs',
        api.GET('/api/print-runs', { params: { query: { details: 'any' } } }),
      ),
  });
}

export function detailsCountQuery(api: Api) {
  return queryOptions({
    queryKey: DETAILS_COUNT_KEY,
    queryFn: () =>
      read('GET /api/print-runs/details-count', api.GET('/api/print-runs/details-count')),
  });
}

/** The body of `POST /api/print-runs/recount`. */
export type RecountBody = NonNullable<
  paths['/api/print-runs/recount']['post']['requestBody']
>['content']['application/json'];
/** What a recount answers: the parts and filaments of the ticked runs, and what each run gets. */
export type RecountAnswer =
  paths['/api/print-runs/recount']['post']['responses'][200]['content']['application/json'];

/** A write the server refused: its code, and its own words, which name a refused row. */
export class Refused extends Error {
  readonly code: string | null;

  constructor(code: string | null, message: string) {
    super(message);
    this.name = 'Refused';
    this.code = code;
  }
}

function refusal(error: unknown): Refused {
  const body = (error ?? {}) as { code?: unknown; message?: unknown };
  return new Refused(
    typeof body.code === 'string' ? body.code : null,
    typeof body.message === 'string' ? body.message : '',
  );
}

/**
 * Spreads a counted pile over the ticked runs. Send every row the pile lists: a row left out means no
 * rejects of that part, and would wipe the numbers a recovered run came with. Throws `Refused`.
 */
export async function recountRuns(api: Api, body: RecountBody): Promise<RecountAnswer> {
  const { data, error } = await api.POST('/api/print-runs/recount', { body });
  if (data === undefined) throw refusal(error);
  return data;
}

/** Gives a settled run its full reject count per part, with why, and clears its mark. Throws `Refused`. */
export async function changeRunRejects(
  api: Api,
  runId: string,
  rejects: Record<string, number>,
  reasonId: string | null,
): Promise<void> {
  const { data, error } = await api.PUT('/api/print-runs/{id}/rejects', {
    params: { path: { id: runId } },
    body: { rejects, reasonId },
  });
  if (data === undefined) throw refusal(error);
}

/** Says a marked run's rejects are right as they are. Throws `Refused`. */
export async function runAllGood(api: Api, runId: string): Promise<void> {
  const { data, error } = await api.POST('/api/print-runs/{id}/all-good', {
    params: { path: { id: runId } },
  });
  if (data === undefined) throw refusal(error);
}

/** What the screen "Bind to a plate" needs for an external run. */
export type BindOptions =
  paths['/api/print-runs/{id}/bind-options']['get']['responses'][200]['content']['application/json'];
export type BindPlate = BindOptions['plates'][number];
/** The body of `POST /api/print-runs/{id}/bind`. */
export type BindBody = NonNullable<
  paths['/api/print-runs/{id}/bind']['post']['requestBody']
>['content']['application/json'];

/**
 * The plates of the printer's profile with the nearest name first, and the allocation a start would
 * propose for `versionId` (the nearest plate's newest version when it is null).
 */
export function bindOptionsQuery(api: Api, runId: string, versionId: string | null) {
  return queryOptions({
    queryKey: [...PRINT_RUNS_KEY, runId, 'bind-options', versionId],
    queryFn: () =>
      read(
        'GET /api/print-runs/{id}/bind-options',
        api.GET('/api/print-runs/{id}/bind-options', {
          params: {
            path: { id: runId },
            ...(versionId === null ? {} : { query: { versionId } }),
          },
        }),
      ),
  });
}

/** Gives an external run a plate version, its allocation and rejects. Throws `Refused`. */
export async function bindRun(api: Api, runId: string, body: BindBody): Promise<void> {
  const { data, error } = await api.POST('/api/print-runs/{id}/bind', {
    params: { path: { id: runId } },
    body,
  });
  if (data === undefined) throw refusal(error);
}
