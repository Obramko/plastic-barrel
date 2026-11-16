import type { paths } from '@plastic-barrel/sdk';
import { queryOptions } from '@tanstack/react-query';
import { type Api, ApiError } from '../../app/api.ts';

/** An uploaded file that waits to become a plate version, as `GET /api/uploads` lists it. */
export type Upload =
  paths['/api/uploads']['get']['responses'][200]['content']['application/json'][number];
/** One upload with what the "Link the file" dialog offers. */
export type UploadDetail =
  paths['/api/uploads/{id}']['get']['responses'][200]['content']['application/json'];
export type Candidates = UploadDetail['candidates'];
/** What became of a file sent to `POST /api/uploads`. */
export type ReceiveResult =
  paths['/api/uploads']['post']['responses'][201]['content']['application/json']['result'];
/** The body of `POST /api/uploads/{id}/confirm`. */
export type ConfirmBody = NonNullable<
  paths['/api/uploads/{id}/confirm']['post']['requestBody']
>['content']['application/json'];
export type SlotFeed = ConfirmBody['slots'][number]['feed'];

/** One folder of a printer's gcode files. */
export type PrinterFolder =
  paths['/api/printers/{id}/gcode-files']['get']['responses'][200]['content']['application/json'];
export type PrinterFolderFile = PrinterFolder['files'][number];
/** What became of each file of `POST /api/printers/{id}/gcode-files/import`. */
type ImportResults =
  paths['/api/printers/{id}/gcode-files/import']['post']['responses'][200]['content']['application/json']['results'];

export const UPLOADS_KEY = ['uploads'] as const;

/** A file larger than this goes in parts; a smaller one in one request (upload sessions design). */
const ONE_REQUEST_BYTES = 8 * 1024 * 1024;
export const PRINTER_FILES_KEY = ['printer-files'] as const;

/** One folder of a printer, `''` being the `gcodes` root. */
export function printerFolderQuery(api: Api, printerId: string, dir: string) {
  return queryOptions({
    queryKey: [...PRINTER_FILES_KEY, printerId, dir],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/gcode-files', {
        params: { path: { id: printerId }, query: { dir } },
      });
      if (data === undefined) {
        throw new ApiError('GET /api/printers/{id}/gcode-files', response.status);
      }
      return data;
    },
  });
}

/** At most this many folder cards ask a printer at the same time. */
const CARDS_AT_ONCE = 2;
let asking = 0;
const waiting: Array<() => void> = [];

/** Runs `work` when a turn is free, so a page of folders does not flood the printer. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (asking >= CARDS_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else asking += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) asking -= 1;
    else next();
  }
}

/** The pictures of a folder's newest files, for its card. */
export function folderPicturesQuery(api: Api, printerId: string, dir: string) {
  return queryOptions({
    queryKey: [...PRINTER_FILES_KEY, printerId, dir, 'pictures'],
    staleTime: 60_000,
    queryFn: () =>
      inTurn(async () => {
        const { data, response } = await api.GET('/api/printers/{id}/gcode-files/pictures', {
          params: { path: { id: printerId }, query: { dir } },
        });
        if (data === undefined) {
          throw new ApiError('GET /api/printers/{id}/gcode-files/pictures', response.status);
        }
        return data.urls;
      }),
  });
}

/** How often the page asks after files it waits for. */
const IMPORT_POLL_MS = 500;

export const IMPORTS_KEY = ['printer-imports'] as const;

export type ImportJob =
  paths['/api/imports']['get']['responses'][200]['content']['application/json'][number];

async function readImports(api: Api): Promise<ImportJob[]> {
  const { data, response } = await api.GET('/api/imports');
  if (data === undefined) throw new ApiError('GET /api/imports', response.status);
  // The client widens the outline pairs to arrays; the schema's own type keeps them pairs.
  return data as ImportJob[];
}

/** The imports running or just ended; `import_changed` makes it read again. */
export function importsQuery(api: Api) {
  return queryOptions({ queryKey: IMPORTS_KEY, queryFn: () => readImports(api) });
}

/**
 * Imports files from a printer and answers what became of each. The server takes them in the
 * background, since a large file outlasts a reverse proxy's read timeout, and this follows them.
 */
export async function importPrinterFiles(
  api: Api,
  printerId: string,
  paths: string[],
): Promise<ImportResults> {
  const { data, response } = await api.POST('/api/printers/{id}/gcode-files/import', {
    params: { path: { id: printerId } },
    body: { paths, background: true },
  });
  if (data === undefined || !('jobs' in data)) {
    throw new ApiError('POST /api/printers/{id}/gcode-files/import', response.status);
  }
  const ids = new Set(data.jobs.map((job) => job.id));
  for (;;) {
    const mine = (await readImports(api)).filter((job) => ids.has(job.id));
    if (mine.every((job) => job.state !== 'running')) {
      return mine.map(({ path, state, result, error }) =>
        state === 'done' ? { path, result } : { path, error: error ?? state },
      ) as ImportResults;
    }
    await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_MS));
  }
}

/** The uploads that wait for a person; `upload_changed` makes it read again. */
export function waitingUploadsQuery(api: Api) {
  return queryOptions({
    queryKey: [...UPLOADS_KEY, 'waiting'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/uploads', {
        params: { query: { state: 'waiting' } },
      });
      if (data === undefined) throw new ApiError('GET /api/uploads', response.status);
      // The client widens the outline pairs to arrays; the schema's own type keeps them pairs.
      return data as Upload[];
    },
  });
}

export function uploadQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...UPLOADS_KEY, 'one', id],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/uploads/{id}', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET /api/uploads/{id}', response.status);
      return data as UploadDetail;
    },
  });
}

/**
 * Sends a gcode file from the browser: up to one part's size as the raw body of `POST /api/uploads`,
 * a larger one in parts through an upload session, so a proxy that limits a request body lets it
 * through. `onProgress` hears the bytes the server holds after each part of a large file.
 */
export async function sendFile(
  api: Api,
  file: File,
  onProgress?: (sentBytes: number) => void,
): Promise<{ result: ReceiveResult } | { error: unknown }> {
  if (file.size > ONE_REQUEST_BYTES) {
    // Loaded only when needed: this module is in every page's first load, the sender is not.
    const { sendInParts } = await import('./sendInParts.ts');
    return sendInParts<ReceiveResult>(api, file, onProgress === undefined ? {} : { onProgress });
  }
  const { data, error } = await api.POST('/api/uploads', {
    params: { query: { source: 'browser', name: file.name } },
    body: file as never,
    bodySerializer: (body: unknown) => body as BodyInit,
    headers: { 'content-type': 'application/octet-stream' },
  });
  return data === undefined ? { error } : { result: data.result as ReceiveResult };
}

/** A one-off file the farm keeps, as `GET /api/one-off-files` lists it (plain printing 4.1). */
export type OneOffFile =
  paths['/api/one-off-files']['get']['responses'][200]['content']['application/json'][number];

/** One-off files read again on `upload_changed` (through `UPLOADS_KEY`) and on `run_changed`. */
export const ONE_OFF_KEY = [...UPLOADS_KEY, 'one-off'] as const;

/** One-off files, newest first. */
export function oneOffFilesQuery(api: Api) {
  return queryOptions({
    queryKey: ONE_OFF_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/one-off-files');
      if (data === undefined) throw new ApiError('GET /api/one-off-files', response.status);
      return data;
    },
  });
}
