import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type ConfigBackups, PrinterFileError } from '@plastic-barrel/core';
import {
  type ConfigBackupRepository,
  type ConfigVersionContent,
  FileStorageError,
  type PrinterRepository,
} from '@plastic-barrel/db';
import { formatPatch, structuredPatch } from 'diff';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { sendFileError } from '../files.ts';
import { DateTime, ErrorBody, IdParams } from '../schemas.ts';

const PrinterNotFound = fail('printer_not_found', 'No such printer');
const VersionNotFound = fail('config_version_not_found', 'The printer has no such version');
const DiffTooLarge = fail('diff_too_large', 'The two versions differ too much to compare');
const Unavailable = { error: 'The printer cannot be asked right now' };

/** Lines of context around each change, as `diff -u` shows by default. */
const DIFF_CONTEXT = 3;
/** How long a diff may take before it is given up; config files rarely come near it. */
const DIFF_TIMEOUT_MS = 2000;

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const ConfigFileChange = Type.Object({
  path: Type.String(),
  change: Type.Union([Type.Literal('added'), Type.Literal('changed'), Type.Literal('removed')]),
});

const ConfigBackupRun = Type.Object(
  {
    takenAt: DateTime,
    changes: Type.Array(ConfigFileChange, {
      description:
        'Files whose content differs from their last copy, new ones and ones the printer no ' +
        'longer lists. Each got a new version.',
    }),
    skipped: Type.Array(
      Type.Object({
        path: Type.String(),
        reason: Type.Union([
          Type.Literal('binary'),
          Type.Literal('too_large'),
          Type.Literal('unreadable'),
          Type.Literal('no_answer'),
        ]),
      }),
      {
        description:
          'Files the backup did not copy: archives, pictures and compiled files, files over 1 MiB, ' +
          'files that changed while they were read, and `no_answer` for files a connected printer ' +
          'did not send in time. These keep their last copy and do not count as removed.',
      },
    ),
  },
  { description: 'What one backup of the printer’s configuration files found.' },
);

const ConfigVersion = Type.Object({
  id: Type.Integer({ description: 'The version, rising over time.' }),
  path: Type.String({
    description: 'Relative to the configuration folder, such as `printer.cfg`.',
  }),
  takenAt: DateTime,
  removed: Type.Boolean({ description: 'The printer no longer listed the file at this backup.' }),
  sizeBytes: Nullable(Type.Integer()),
  modifiedAt: Nullable(DateTime),
});

const ConfigFileHistory = Type.Object({
  path: Type.String(),
  versions: Type.Array(Type.Omit(ConfigVersion, ['path']), { description: 'Newest first.' }),
});

const ConfigVersionWithContent = Type.Object({
  ...ConfigVersion.properties,
  content: Nullable(
    Type.String({ description: 'The file as UTF-8 text; null for a removed file.' }),
  ),
});

const DiffLine = Type.Object({
  kind: Type.Union([Type.Literal('context'), Type.Literal('added'), Type.Literal('removed')]),
  text: Type.String({ description: 'The line without its end of line.' }),
});

const ConfigDiff = Type.Object({
  from: ConfigVersion,
  to: ConfigVersion,
  unified: Type.String({
    description: 'The difference as a unified diff, as `diff -u` writes it; empty when none.',
  }),
  hunks: Type.Array(
    Type.Object({
      oldStart: Type.Integer(),
      oldLines: Type.Integer(),
      newStart: Type.Integer(),
      newLines: Type.Integer(),
      lines: Type.Array(DiffLine),
    }),
    { description: 'The same difference as lines tagged added, removed or context.' },
  ),
});

const VersionParams = Type.Object({
  id: Type.String({ format: 'uuid' }),
  version: Type.Integer({ minimum: 1 }),
});

const LINE_KINDS = { ' ': 'context', '+': 'added', '-': 'removed' } as const;

function metadata({ content: _content, ...version }: ConfigVersionContent) {
  return version;
}

/** The difference between two versions, or null when it would take too long to compute. */
function diff(from: ConfigVersionContent, to: ConfigVersionContent) {
  const patch = structuredPatch(from.path, to.path, from.content ?? '', to.content ?? '', '', '', {
    context: DIFF_CONTEXT,
    timeout: DIFF_TIMEOUT_MS,
  });
  if (patch === undefined) return null;
  return {
    from: metadata(from),
    to: metadata(to),
    unified:
      patch.hunks.length === 0
        ? ''
        : formatPatch(patch, {
            includeIndex: false,
            includeUnderline: false,
            includeFileHeaders: true,
          }),
    hunks: patch.hunks.map((hunk) => ({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      // "\ No newline at end of file" stays in the unified text only.
      lines: hunk.lines.flatMap((line) => {
        const kind = LINE_KINDS[line[0] as keyof typeof LINE_KINDS];
        return kind === undefined ? [] : [{ kind, text: line.slice(1) }];
      }),
    })),
  };
}

/** Backups of the printers' configuration files (spec 4.15). */
export function configBackupRoutes(
  app: FastifyInstance,
  deps: {
    printers: PrinterRepository;
    backups: ConfigBackups;
    configBackups: ConfigBackupRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];

  api.get(
    '/api/printers/:id/config-backups',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          "The backed-up versions of the printer's configuration files, by path, newest first, " +
          'and what the last backup since the server started found. Only names, times and sizes; ' +
          'the content needs `printers.manage`. A backup runs when the printer connects and every ' +
          '`configBackupIntervalH` hours, and stores a version only when a file changed. An ' +
          'archived printer keeps its versions and answers too, but is no longer backed up.',
        params: IdParams,
        response: {
          200: Type.Object({
            lastRun: Nullable(ConfigBackupRun),
            files: Type.Array(ConfigFileHistory),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if ((await deps.printers.status(printerId)) === null) {
        return reply.code(404).send(PrinterNotFound);
      }
      const files = await deps.configBackups.files(printerId);
      return {
        lastRun: deps.backups.lastRun(printerId),
        files: files.map((file) => ({
          path: file.path,
          versions: file.versions.map(({ path: _path, ...version }) => version),
        })),
      };
    },
  );

  api.post(
    '/api/printers/:id/config-backups',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          "Backs the printer's configuration files up now, or waits for the backup already " +
          'running. The printer is only asked to list and send its files. 503 when it cannot be ' +
          'asked; nothing is stored then.',
        params: IdParams,
        response: { 200: ConfigBackupRun, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const run = await deps.backups.run(request.params.id);
        return run ?? reply.code(404).send(PrinterNotFound);
      } catch (error) {
        if (!(error instanceof PrinterFileError)) throw error;
        return reply.code(503).send(Unavailable);
      }
    },
  );

  api.get(
    '/api/printers/:id/config-backups/versions/:version',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'One backed-up version of a configuration file with its content. Config files may hold ' +
          'secrets such as API keys, so this needs `printers.manage`. 410 `file_missing` when the ' +
          'stored bytes of the version are gone.',
        params: VersionParams,
        response: { 200: ConfigVersionWithContent, 404: ErrorBody, 410: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, version } = request.params;
      try {
        return (
          (await deps.configBackups.version(id, version)) ?? reply.code(404).send(VersionNotFound)
        );
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
    },
  );

  api.get(
    '/api/printers/:id/config-backups/diff',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'What changed from one backed-up version to another of the same printer, computed on the ' +
          'server with three lines of context. A removed file compares as an empty one. Needs ' +
          '`printers.manage`, since the lines are content. 422 `diff_too_large` when the two are ' +
          'too different to compare in reasonable time; 410 `file_missing` when the stored bytes ' +
          'of one of them are gone.',
        params: IdParams,
        querystring: Type.Object({
          from: Type.Integer({ minimum: 1, description: 'The older version, usually.' }),
          to: Type.Integer({ minimum: 1 }),
        }),
        response: { 200: ConfigDiff, 404: ErrorBody, 410: ErrorBody, 422: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      try {
        const [from, to] = await Promise.all([
          deps.configBackups.version(id, request.query.from),
          deps.configBackups.version(id, request.query.to),
        ]);
        if (from === null || to === null) return reply.code(404).send(VersionNotFound);
        return diff(from, to) ?? reply.code(422).send(DiffTooLarge);
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
    },
  );
}
