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

/** Imports files from a printer and answers what became of each. */
export async function importPrinterFiles(
  api: Api,
  printerId: string,
  paths: string[],
): Promise<ImportResults> {
  const { data, response } = await api.POST('/api/printers/{id}/gcode-files/import', {
    params: { path: { id: printerId } },
    body: { paths },
  });
  if (data === undefined) {
    throw new ApiError('POST /api/printers/{id}/gcode-files/import', response.status);
  }
  return data.results as ImportResults;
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

/** Sends a gcode file as the raw body of `POST /api/uploads`, from the browser. */
export async function sendFile(
  api: Api,
  file: File,
): Promise<{ result: ReceiveResult } | { error: unknown }> {
  const { data, error } = await api.POST('/api/uploads', {
    params: { query: { source: 'browser', name: file.name } },
    body: file as never,
    bodySerializer: (body: unknown) => body as BodyInit,
    headers: { 'content-type': 'application/octet-stream' },
  });
  return data === undefined ? { error } : { result: data.result as ReceiveResult };
}
