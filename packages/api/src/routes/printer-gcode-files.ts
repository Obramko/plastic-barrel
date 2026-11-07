import { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { PrinterFileError, PrinterUploadError } from '@plastic-barrel/core';
import type {
  AccountRepository,
  FileStore,
  PrinterRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import {
  FileNotRecordedError,
  FilePrintingError,
  PrinterFileLookupError,
  type PrinterFileService,
  PrintWritesOffError,
  VersionFileMissingError,
} from '../printer-files.ts';
import type { UploadService } from '../uploads.ts';
import { ReceiveResultSchema, resultOut, storeGcode, usernames } from './uploads.ts';

interface PrinterGcodeFileDeps {
  printerFileService: PrinterFileService;
  uploadService: UploadService;
  printers: PrinterRepository;
  files: FileStore;
  settings: SettingsRepository;
  accounts: AccountRepository;
}

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const GcodeFileSchema = Type.Object({
  path: Type.String({ description: 'The path under the printer’s gcodes root.' }),
  name: Type.String(),
  sizeBytes: Type.Integer(),
  modifiedAt: Type.String({ format: 'date-time' }),
  estimatedTimeS: Nullable(Type.Number()),
  slicer: Nullable(Type.String()),
  nozzleMm: Nullable(Type.Number()),
  bedTempC: Nullable(Type.Number()),
  adopted: Type.Boolean({
    description: 'Whether the manager took the file over from the printer.',
  }),
  wanted: Nullable(
    Type.String({
      description:
        'Where the manager would put an adopted file that lies elsewhere; null for any other file.',
    }),
  ),
  recorded: Nullable(
    Type.Object(
      {
        versionId: Type.String({ format: 'uuid' }),
        plateId: Type.String({ format: 'uuid' }),
        plateName: Type.String(),
        versionNumber: Type.Integer(),
      },
      { description: 'The plate version the manager knows this file as; null for any other file.' },
    ),
  ),
  thumbnailUrl: Nullable(Type.String()),
});

const PrinterName = Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() });

/** Who uses a folder that several printers share. */
export const SharedFolderSchema = Nullable(
  Type.Object(
    {
      owner: PrinterName,
      sharers: Type.Array(PrinterName, {
        description: 'The printers that take their files from the owner.',
      }),
    },
    { description: 'The printers of a shared `gcodes` folder; null for a folder of its own.' },
  ),
);

const FolderSchema = Type.Object({
  dir: Type.String({ description: 'The folder under `gcodes`; empty is the root.' }),
  sharedFolder: SharedFolderSchema,
  folders: Type.Array(
    Type.Object({
      name: Type.String(),
      managed: Type.Boolean({
        description: 'Whether the folder is the printer’s path prefix or lies inside it.',
      }),
    }),
  ),
  files: Type.Array(GcodeFileSchema),
});

/** Whether a path a client sent stays under `gcodes`. */
function insideGcodes(path: string): boolean {
  return (
    !path.includes('\\') &&
    path.split('/').every((part) => part !== '..' && part !== '.' && part !== '')
  );
}

/** A printer's gcode files (M2b spec 3.2, R16): one folder at a time, thumbnails and imports. */
export function printerGcodeFileRoutes(app: FastifyInstance, deps: PrinterGcodeFileDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];
  const service = deps.printerFileService;

  function sendFileProblem(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof PrinterFileLookupError) {
      return reply.code(404).send(fail('printer_not_found', 'No such printer'));
    }
    if (error instanceof PrinterFileError) {
      return reply
        .code(503)
        .send(fail('printer_unreachable', 'The printer cannot be asked for its files right now'));
    }
    throw error;
  }

  api.get(
    '/api/printers/:id/gcode-files',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'One folder of a printer’s gcode files',
        params: IdParams,
        querystring: Type.Object({ dir: Type.Optional(Type.String()) }),
        response: { 200: FolderSchema, 400: ErrorBody, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const dir = request.query.dir ?? '';
      if (dir !== '' && !insideGcodes(dir)) {
        return reply.code(400).send(fail('invalid_request', 'Not a folder under gcodes'));
      }
      try {
        return await service.folder(request.params.id, dir);
      } catch (error) {
        return sendFileProblem(reply, error);
      }
    },
  );

  api.get(
    '/api/printers/:id/gcode-files/thumbnail',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'The thumbnail of a file on a printer',
        params: IdParams,
        querystring: Type.Object({ path: Type.String() }),
        response: { 400: ErrorBody, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { path } = request.query;
      if (!insideGcodes(path)) {
        return reply.code(400).send(fail('invalid_request', 'Not a path under gcodes'));
      }
      try {
        const thumbnail = await service.thumbnail(request.params.id, path);
        if (thumbnail === null) {
          return reply.code(404).send(fail('not_found', 'This file has no thumbnail'));
        }
        return reply.type(thumbnail.mediaType).send(Readable.from(thumbnail.bytes) as never);
      } catch (error) {
        if (error instanceof PrinterFileError && error.problem === 'not_found') {
          return reply.code(404).send(fail('not_found', 'This file has no thumbnail'));
        }
        return sendFileProblem(reply, error);
      }
    },
  );

  /** Answers why a file was not moved or copied. */
  function sendWriteProblem(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof FileNotRecordedError) {
      return reply.code(404).send(fail('not_found', 'The manager has no record of this file'));
    }
    if (error instanceof FilePrintingError) {
      return reply.code(409).send(fail('file_printing', 'A printer prints this file now'));
    }
    if (error instanceof PrintWritesOffError) {
      return reply
        .code(409)
        .send(fail('print_writes_off', 'This server may not write to this printer'));
    }
    if (error instanceof VersionFileMissingError) {
      return reply.code(409).send(fail('version_without_file', 'The version has no file to send'));
    }
    if (error instanceof PrinterUploadError) {
      return error.code === 'in_use'
        ? reply.code(409).send(fail('printer_file_in_use', 'The printer has this file loaded'))
        : reply.code(502).send(fail('printer_upload_failed', error.message));
    }
    return sendFileProblem(reply, error);
  }

  const writeSchema = {
    params: IdParams,
    body: Type.Object({ path: Type.String() }),
    response: {
      200: Type.Object({ path: Type.String() }),
      404: ErrorBody,
      409: ErrorBody,
      502: ErrorBody,
      503: ErrorBody,
    },
  };

  api.post(
    '/api/printers/:id/gcode-files/move',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        summary: 'Move a file on a printer to where the manager would put it',
        description:
          'Renames a recorded file to the path the template and prefix give its version, checked as an upload is: a person’s file there is never replaced. Prints started by the old name from the printer’s own screen stop working.',
        ...writeSchema,
      },
    },
    async (request, reply) => {
      try {
        return await service.move(request.params.id, request.body.path);
      } catch (error) {
        return sendWriteProblem(reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/gcode-files/copy',
    {
      config: { permission: 'files.confirm' },
      schema: {
        tags,
        summary: 'Upload the marked file to where the manager would put it',
        description:
          'Uploads the marked file of a recorded file’s version to the template’s path and leaves the file where it is. A start on this printer then uses the copy.',
        ...writeSchema,
      },
    },
    async (request, reply) => {
      const stopped = new AbortController();
      request.raw.once('close', () => stopped.abort());
      try {
        return await service.copy(request.params.id, request.body.path, stopped.signal);
      } catch (error) {
        return sendWriteProblem(reply, error);
      }
    },
  );

  api.post(
    '/api/printers/:id/gcode-files/import',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        summary: 'Import sliced files from a printer',
        description:
          'Downloads each file and receives it as an upload from source `printer`, taken for the printer’s profile. The printer is only read. Each path answers on its own: `result` as for an upload, or `error`, a code such as `not_found` or `not_gcode`.',
        params: IdParams,
        body: Type.Object({ paths: Type.Array(Type.String(), { minItems: 1, maxItems: 100 }) }),
        response: {
          200: Type.Object({
            results: Type.Array(
              Type.Union([
                Type.Object({ path: Type.String(), result: ReceiveResultSchema }),
                Type.Object({ path: Type.String(), error: Type.String() }),
              ]),
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const names = await usernames(deps.accounts);
      const results = [];
      // One at a time: each file is streamed through the store, and a printer's link is narrow.
      for (const path of request.body.paths) {
        if (!insideGcodes(path)) {
          results.push({ path, error: 'not_found' });
          continue;
        }
        try {
          const bytes = await service.download(printer.id, path);
          const stored = await storeGcode(deps, Readable.from(bytes)).catch((error: unknown) => {
            // The headers came, so what fails here is the printer breaking off mid-file.
            request.log.warn({ err: error, path }, 'A file from a printer broke off');
            return { refused: 'unavailable' };
          });
          if ('refused' in stored) {
            results.push({ path, error: stored.refused });
            continue;
          }
          const result = await deps.uploadService.receive(stored.file, {
            name: path.slice(path.lastIndexOf('/') + 1),
            source: 'printer',
            by: request.principal?.userId ?? null,
            endpoint:
              printer.profileId === null ? null : { id: null, profileId: printer.profileId },
            printer: { id: printer.id, name: printer.name, path },
          });
          results.push({ path, result: resultOut(result, names) as never });
        } catch (error) {
          if (!(error instanceof PrinterFileError)) throw error;
          results.push({ path, error: error.problem });
        }
      }
      return { results };
    },
  );
}
