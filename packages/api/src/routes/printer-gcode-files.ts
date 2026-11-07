import { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  type FarmHooks,
  PrinterFileError,
  PrinterUploadError,
} from '@plastic-barrel/core';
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
  VersionFileDamagedError,
  VersionFileMissingError,
} from '../printer-files.ts';
import { type ImportJob, type ImportOutcome, PrinterImports } from '../printer-imports.ts';
import type { UploadService } from '../uploads.ts';
import { ReceiveResultSchema, resultOut, storeGcode, usernames } from './uploads.ts';

interface PrinterGcodeFileDeps {
  printerFileService: PrinterFileService;
  uploadService: UploadService;
  printers: PrinterRepository;
  files: FileStore;
  settings: SettingsRepository;
  accounts: AccountRepository;
  hooks: FarmHooks;
  clock: Clock;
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

const ImportJobSchema = Type.Object({
  id: Type.String(),
  printerId: Type.String(),
  printerName: Type.String(),
  path: Type.String(),
  name: Type.String(),
  state: Type.Union([
    Type.Literal('running'),
    Type.Literal('done'),
    Type.Literal('failed'),
    Type.Literal('cancelled'),
  ]),
  sentBytes: Type.Number(),
  totalBytes: Type.Number({ description: 'Zero while the size is not known.' }),
  startedAt: Type.String({ format: 'date-time' }),
  endedAt: Nullable(Type.String({ format: 'date-time' })),
  result: Nullable(ReceiveResultSchema),
  error: Nullable(Type.String()),
});

/** The bytes as they pass, told to `onBytes`; a stop breaks the stream, even a silent one. */
async function* counted(
  bytes: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  onBytes: (sentBytes: number) => void,
): AsyncIterable<Uint8Array> {
  signal.throwIfAborted();
  const reader = bytes[Symbol.asyncIterator]();
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  stopped.catch(() => {});
  let sent = 0;
  try {
    for (;;) {
      const next = await Promise.race([reader.next(), stopped]);
      if (next.done === true) return;
      sent += next.value.byteLength;
      onBytes(sent);
      yield next.value;
    }
  } finally {
    // Not awaited: a reader that hangs must not hold up the stop.
    void reader.return?.().catch(() => {});
  }
}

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

  /** One file off the printer and into the uploads; a stop or a broken link ends it as an error. */
  async function importOne(
    job: ImportJob,
    signal: AbortSignal,
    onBytes: (sentBytes: number, totalBytes?: number) => void,
  ): Promise<ImportOutcome> {
    const { path, printerId } = job;
    if (!insideGcodes(path)) return { error: 'not_found' };
    const printer = await deps.printers.get(printerId);
    if (printer === null) return { error: 'not_found' };
    try {
      const size = await service.sizeOf(printerId, path).catch(() => null);
      if (size !== null) onBytes(0, size);
      const bytes = await service.download(printerId, path);
      const stored = await storeGcode(deps, Readable.from(counted(bytes, signal, onBytes))).catch(
        (error: unknown) => {
          // The headers came, so what fails here is the printer breaking off mid-file.
          app.log.warn({ err: error, path }, 'A file from a printer broke off');
          return { refused: 'unavailable' };
        },
      );
      if ('refused' in stored) return { error: stored.refused };
      const result = await deps.uploadService.receive(stored.file, {
        name: job.name,
        source: 'printer',
        by: job.by,
        endpoint: printer.profileId === null ? null : { id: null, profileId: printer.profileId },
        printer: { id: printer.id, name: printer.name, path },
      });
      return { result: resultOut(result, await usernames(deps.accounts)) };
    } catch (error) {
      if (!(error instanceof PrinterFileError)) throw error;
      return { error: error.problem };
    }
  }

  const imports = new PrinterImports({
    hooks: deps.hooks,
    clock: deps.clock,
    onHookError: (error, tap) => app.log.warn({ err: error, tap }, 'importChanged listener failed'),
    run: importOne,
  });
  app.addHook('onClose', async () => imports.stop());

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
    '/api/printers/:id/gcode-files/pictures',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'The thumbnails of a folder’s newest files, for its card',
        params: IdParams,
        querystring: Type.Object({ dir: Type.String() }),
        response: {
          200: Type.Object({ urls: Type.Array(Type.String()) }),
          400: ErrorBody,
          404: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { dir } = request.query;
      if (!insideGcodes(dir)) {
        return reply.code(400).send(fail('invalid_request', 'Not a folder under gcodes'));
      }
      try {
        return { urls: await service.folderPictures(request.params.id, dir) };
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
        querystring: Type.Object({
          path: Type.String(),
          v: Type.Optional(
            Type.String({
              description:
                'The file’s time, as `thumbnailUrl` gives it: a new file is a new address, so the answer may be cached.',
            }),
          ),
        }),
        response: { 400: ErrorBody, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      const { path, v } = request.query;
      if (!insideGcodes(path)) {
        return reply.code(400).send(fail('invalid_request', 'Not a path under gcodes'));
      }
      try {
        const thumbnail = await service.thumbnail(request.params.id, path);
        if (thumbnail === null) {
          return reply.code(404).send(fail('not_found', 'This file has no thumbnail'));
        }
        if (v !== undefined) reply.header('cache-control', 'private, max-age=86400');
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
    if (error instanceof VersionFileDamagedError) {
      return reply.code(410).send(fail('file_damaged', error.message));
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
          'Downloads each file and receives it as an upload from source `printer`, taken for the printer’s profile. The printer is only read. Each path answers on its own: `result` as for an upload, or `error`, a code such as `not_found` or `not_gcode`. With `background` it answers 202 at once with a job per path, and `GET /api/imports` follows them; a large file outlasts the read timeout of a reverse proxy.',
        params: IdParams,
        body: Type.Object({
          paths: Type.Array(Type.String(), { minItems: 1, maxItems: 100 }),
          background: Type.Optional(Type.Boolean()),
        }),
        response: {
          200: Type.Object({
            results: Type.Array(
              Type.Union([
                Type.Object({ path: Type.String(), result: ReceiveResultSchema }),
                Type.Object({ path: Type.String(), error: Type.String() }),
              ]),
            ),
          }),
          202: Type.Object({
            jobs: Type.Array(Type.Object({ id: Type.String(), path: Type.String() })),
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
      const by = request.principal?.userId ?? null;
      const started = imports.start(printer, request.body.paths, by);
      if (request.body.background === true) {
        return reply
          .code(202)
          .send({ jobs: started.map(({ job }) => ({ id: job.id, path: job.path })) });
      }
      const results = [];
      for (const { job, ended } of started) {
        results.push({ path: job.path, ...(await ended) });
      }
      return { results: results as never };
    },
  );

  api.get(
    '/api/imports',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        summary: 'Imports running or just ended',
        description:
          'Each file of `POST /api/printers/:id/gcode-files/import`, while it is on its way and for ten minutes after. `import_changed` says when to read again. An import a restart cuts off is gone.',
        response: { 200: Type.Array(ImportJobSchema) },
      },
    },
    async () =>
      imports.list().map(({ by: _by, startedAt, endedAt, result, ...job }) => ({
        ...job,
        startedAt: startedAt.toISOString(),
        endedAt: endedAt?.toISOString() ?? null,
        result: result as never,
      })),
  );

  api.post(
    '/api/imports/:id/cancel',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        summary: 'Stop an import',
        params: IdParams,
        response: { 200: Type.Object({ id: Type.String() }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!imports.cancel(request.params.id)) {
        return reply.code(404).send(fail('not_found', 'No such import running'));
      }
      return { id: request.params.id };
    },
  );
}
