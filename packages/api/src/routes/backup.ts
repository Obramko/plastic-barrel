import { PassThrough } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import { FileStorageError } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { BackupRefused, type RefusalCode } from '../backup/farm-backup.ts';
import { BackupBusy, type FarmBackups } from '../backup/farm-backups.ts';
import type { RestoreOutcome } from '../backup/pending-restore.ts';
import { fail } from '../errors.ts';
import { sendFileError } from '../files.ts';
import { ErrorBody } from '../schemas.ts';
import { UploadSessionError, type UploadSessions } from '../upload-sessions.ts';
import { sendSessionError, sessionOut, UploadSessionSchema } from './upload-sessions.ts';

const tags = ['backup'];

/** The status a refusal answers with: the farm's state is a conflict, the archive's content is not. */
const REFUSAL_STATUS: Record<RefusalCode, number> = {
  not_a_backup: 422,
  backup_format_unknown: 422,
  backup_from_newer_build: 422,
  backup_damaged: 422,
  backup_changed: 422,
  secret_key_needed: 422,
  secret_key_mismatch: 422,
  farm_not_empty: 409,
  farm_in_use: 409,
};

const RefusalCodeSchema = Type.Unsafe<RefusalCode>({
  type: 'string',
  enum: Object.keys(REFUSAL_STATUS),
  description: 'Why, as an error code of docs/api/errors.md.',
});

const Refusal = Type.Object({ code: RefusalCodeSchema, message: Type.String() });

const OutcomeSchema = Type.Object(
  {
    state: Type.Union([Type.Literal('restored'), Type.Literal('failed')]),
    finishedAt: Type.String({ format: 'date-time' }),
    archiveCreatedAt: Type.Union([Type.String(), Type.Null()], {
      description: 'When the restored archive was made.',
    }),
    code: Type.Union([RefusalCodeSchema, Type.Null()], {
      description: 'Why it failed, when the archive or the farm was refused.',
    }),
    message: Type.Union([Type.String(), Type.Null()], {
      description: 'Why it failed, in English; null after a restore.',
    }),
  },
  { description: 'How the restore at the server’s last start went.' },
);

const MissingSecretSchema = Type.Object({
  kind: Type.Union(
    [Type.Literal('printer'), Type.Literal('ai_connection'), Type.Literal('farm_secret')],
    { description: 'What the secret belongs to.' },
  ),
  id: Type.String({
    description:
      'The id of the printer or AI connection; for a secret of the farm, which one: `github_token`, `spoolman_password`, `google_client_secret` or `google_service_account_key`.',
  }),
  name: Type.Union([Type.String(), Type.Null()], {
    description: 'The name of the printer or connection; null for a secret of the farm.',
  }),
});

function outcomeOut(outcome: RestoreOutcome | null) {
  return outcome === null ? null : { ...outcome, finishedAt: outcome.finishedAt.toISOString() };
}

function sendRefusal(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof BackupRefused) {
    return reply.code(REFUSAL_STATUS[error.code]).send(fail(error.code, error.message));
  }
  if (error instanceof BackupBusy) return reply.code(409).send(fail(error.code, error.message));
  throw error;
}

/** A refusal at the finish, as the session's error. */
function sessionError(error: unknown): unknown {
  if (error instanceof BackupRefused) {
    return new UploadSessionError(REFUSAL_STATUS[error.code], error.code, error.message);
  }
  if (error instanceof BackupBusy) return new UploadSessionError(409, error.code, error.message);
  return error;
}

/** Downloading the farm and restoring an archive into an empty one (backup and restore design, 6). */
export function backupRoutes(
  app: FastifyInstance,
  deps: { backups: FarmBackups; uploadSessions: UploadSessions; farm: FarmRuntime },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/backup',
    {
      config: { permission: 'farm.backup' },
      schema: {
        tags,
        summary: 'Download an archive of the whole farm',
        description:
          'Streams the archive of the backup and restore design, section 2: the manifest, a dump of the database and every stored file, as `plastic-barrel-<yyyymmdd>-<hhmm>.tar`. It has no length: the size is known only after the dump. A backup that fails on the way breaks the connection, and the archive the client got has no end, which a restore refuses. `withKey=true` puts the server’s `PB_SECRET_KEY` into the manifest: the archive alone then restores the farm on any server, and whoever has it can read the printer keys and other secrets. 409 `backup_running` while another download runs.',
        querystring: Type.Object({ withKey: Type.Optional(Type.Boolean()) }),
        response: {
          200: {
            description: 'The archive.',
            content: { 'application/x-tar': { schema: { type: 'string', format: 'binary' } } },
          },
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const out = new PassThrough();
      let running: Promise<void>;
      try {
        running = deps.backups.download(out, request.query.withKey === true);
      } catch (error) {
        return sendRefusal(reply, error);
      }
      running.then(
        () => out.end(),
        (error: unknown) => {
          request.log.error({ err: error }, 'A download of the farm failed');
          // Broken off, so the browser marks the download failed rather than keeping a short archive.
          out.destroy(error as Error);
        },
      );
      // The archive is outside the typed response.
      const untyped: FastifyReply = reply;
      return untyped
        .header('Content-Type', 'application/x-tar')
        .header('Content-Disposition', `attachment; filename="${deps.backups.fileName()}"`)
        .header('Cache-Control', 'no-store')
        .header('X-Accel-Buffering', 'no')
        .send(out);
    },
  );

  api.get(
    '/api/backup/restore',
    {
      config: { permission: 'farm.restore' },
      schema: {
        tags,
        summary: 'Whether the farm can take a restore, and how the last one went',
        description:
          '`refusal` says why a restore would be refused now (a farm that holds data), null when the farm is empty. `waiting` is true once an archive is checked and waits for the restart. `outcome` is the restore at the server’s last start, null when there was none. `missingSecrets` lists what a restore without the archive’s key cleared and nobody has entered yet; an entry goes once the secret is set, its printer is archived or answers without a key, or its connection is removed.',
        response: {
          200: Type.Object({
            refusal: Type.Union([Refusal, Type.Null()]),
            waiting: Type.Boolean(),
            outcome: Type.Union([OutcomeSchema, Type.Null()]),
            missingSecrets: Type.Array(MissingSecretSchema),
          }),
        },
      },
    },
    async () => {
      const state = await deps.backups.state();
      return {
        refusal:
          state.refusal === null
            ? null
            : { code: state.refusal.code, message: state.refusal.message },
        waiting: state.waiting,
        outcome: outcomeOut(state.outcome),
        missingSecrets: await deps.backups.missingSecrets(
          (id) => deps.farm.view(id)?.snapshot.connection === 'online',
        ),
      };
    },
  );

  api.delete(
    '/api/backup/restore/missing-secrets',
    {
      config: { permission: 'farm.restore' },
      schema: {
        tags,
        summary: 'Hide the list of secrets to enter again',
        description:
          'Drops `missingSecrets` of `GET /api/backup/restore`, for secrets the farm no longer needs. No secret changes.',
        response: { 204: Type.Null() },
      },
    },
    async (_request, reply) => {
      await deps.backups.hideMissingSecrets();
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/backup/restore/outcome',
    {
      config: { permission: null },
      schema: {
        tags,
        summary: 'Whether a restore ran at the server’s last start',
        description:
          'Answers without sign-in, because a restore replaces the farm’s users and sign-ins: the page that sent the archive reads it while it waits for the server to come back, and takes an outcome that finished after the `acceptedAt` its upload session answered. Only the state and its time; the reason of a failure is at `GET /api/backup/restore`.',
        response: {
          200: Type.Object({
            state: Type.Union([Type.Literal('restored'), Type.Literal('failed'), Type.Null()]),
            finishedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
          }),
        },
      },
    },
    async () => {
      const outcome = deps.backups.outcome();
      return {
        state: outcome?.state ?? null,
        finishedAt: outcome?.finishedAt.toISOString() ?? null,
      };
    },
  );

  api.post(
    '/api/backup/restore/sessions',
    {
      config: { permission: 'farm.restore' },
      schema: {
        tags,
        summary: 'Start restoring an archive into this empty farm',
        description:
          'Checks the manifest the client read from the archive, the farm and the key, then opens an upload session for the archive (upload sessions design). Send the parts to `PATCH /api/upload-sessions/{id}`, then `POST /api/upload-sessions/{id}/finish`. At the finish the server reads the whole archive, and once it is `done` (`result`: `createdAt`, `appVersion`, `acceptedAt`, `restartInMs`) the server restarts after `restartInMs` and restores the archive at that start; read `GET /api/backup/restore/outcome` until it answers. `secretKey` is the `PB_SECRET_KEY` of the archive’s server, needed only when the archive does not carry it and this server’s key differs (422 `secret_key_needed`). `withoutSecrets: true` says that key is lost: where it is needed and not given, the restore clears the secrets nobody can read, such as printer API keys, and `missingSecrets` of `GET /api/backup/restore` then lists them. The disk needs room for the archive twice (507 `storage_full`).',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 255 }),
          sizeBytes: Type.Integer({ minimum: 1 }),
          manifest: Type.Object(
            {},
            {
              additionalProperties: true,
              description: 'The archive’s `manifest.json`, as the client read it from the file.',
            },
          ),
          secretKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
          withoutSecrets: Type.Optional(Type.Boolean()),
        }),
        response: { 201: UploadSessionSchema, 409: ErrorBody, 422: ErrorBody, 507: ErrorBody },
      },
    },
    async (request, reply) => {
      const owner = request.principal?.userId;
      if (owner === undefined) throw new Error('A restore without a signed-in caller');
      const { name, sizeBytes, manifest } = request.body;
      let prepared: Awaited<ReturnType<FarmBackups['prepare']>>;
      try {
        prepared = await deps.backups.prepare(
          manifest,
          request.body.secretKey ?? null,
          request.body.withoutSecrets === true,
        );
      } catch (error) {
        return sendRefusal(reply, error);
      }
      try {
        const opened = await deps.uploadSessions.open({
          owner,
          permission: 'farm.restore',
          name,
          sizeBytes,
          // The archive and its unpacked files sit on the disk together during the restore.
          roomBytes: sizeBytes * 2,
          finish: async (source, path) => {
            try {
              return await deps.backups.accept(source, path, prepared);
            } catch (error) {
              throw sessionError(error);
            }
          },
        });
        return reply.code(201).send(sessionOut(opened));
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        return sendSessionError(reply, error);
      }
    },
  );
}
