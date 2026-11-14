import { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { ErrorCodeSchema, fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import {
  type SessionCaller,
  type SessionView,
  UploadSessionError,
  type UploadSessions,
} from '../upload-sessions.ts';

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

export const UploadSessionSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    name: Type.String(),
    sizeBytes: Type.Integer({ description: 'The size the session was opened for.' }),
    offsetBytes: Type.Integer({
      description: 'How many bytes have arrived: the next part starts here.',
    }),
    partBytes: Type.Integer({
      description:
        'The part size the server suggests; it takes parts of any size, but a proxy in front may not.',
    }),
    state: Type.Union(
      [
        Type.Literal('receiving'),
        Type.Literal('processing'),
        Type.Literal('done'),
        Type.Literal('failed'),
      ],
      {
        description:
          '`receiving` takes parts; `processing` after the finish while the server reads the file; `done` with `result`, or `failed` with `error`.',
      },
    ),
    result: Type.Unknown({
      description:
        'What the route that opened the session answers for a finished file, once `done`: for `POST /api/uploads/sessions` the body of a `POST /api/uploads`. Null before.',
    }),
    error: Nullable(
      Type.Object(
        {
          status: Type.Integer({ description: 'The HTTP status a single upload would answer.' }),
          code: Nullable(ErrorCodeSchema),
          message: Type.String(),
        },
        { description: 'Why it failed, once `failed`.' },
      ),
    ),
    expiresAt: Type.String({
      format: 'date-time',
      description: 'When the session ends unless a request comes before.',
    }),
  },
  { description: 'A file on its way in, part by part (upload sessions design).' },
);

export function sessionOut(view: SessionView) {
  return { ...view, result: view.result ?? null, expiresAt: view.expiresAt.toISOString() };
}

/** Answers a refused session request with its status and code. */
export function sendSessionError(reply: FastifyReply, error: unknown): FastifyReply {
  if (!(error instanceof UploadSessionError)) throw error;
  return reply.code(error.status).send(fail(error.code, error.message));
}

function callerOf(request: FastifyRequest): SessionCaller {
  const principal = request.principal;
  if (principal === null || principal === undefined) {
    throw new Error('A session route ran without a signed-in caller');
  }
  return { userId: principal.userId, permissions: principal.permissions };
}

/**
 * The requests every upload session takes, whoever opened it (upload sessions design, section 2): read
 * it, send a part, finish it. A consumer opens sessions at its own route.
 */
export function uploadSessionRoutes(
  app: FastifyInstance,
  deps: { uploadSessions: UploadSessions },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['uploads'];
  const config = { permission: 'authenticated' as const };

  api.get(
    '/api/upload-sessions/:id',
    {
      config,
      schema: {
        tags,
        description:
          'An upload session of the caller: how far it has come, and after the finish what became of the file. Another account’s session answers 404.',
        params: IdParams,
        response: { 200: UploadSessionSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return sessionOut(deps.uploadSessions.get(request.params.id, callerOf(request)));
      } catch (error) {
        return sendSessionError(reply, error);
      }
    },
  );

  api.patch(
    '/api/upload-sessions/:id',
    {
      config,
      schema: {
        tags,
        description:
          'Appends a part, the raw bytes, at `offset`, which must be where the file has come to (409 `wrong_offset` otherwise; read the session for it). A part still arriving for the session is stopped first and keeps what it wrote. 413 `past_declared_size` and 415 for a head that is not the right type end the session.',
        params: IdParams,
        querystring: Type.Object({ offset: Type.Integer({ minimum: 0 }) }),
        body: {
          content: {
            'application/octet-stream': { schema: { description: 'The bytes of the part.' } },
          },
        },
        response: {
          200: UploadSessionSchema,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const source = body instanceof Readable ? body : Readable.from([]);
      try {
        const view = await deps.uploadSessions.append(
          request.params.id,
          callerOf(request),
          request.query.offset,
          source,
        );
        return sessionOut(view);
      } catch (error) {
        // A part that broke off keeps what arrived; the error goes to the log.
        return sendSessionError(reply, error);
      }
    },
  );

  api.post(
    '/api/upload-sessions/:id/finish',
    {
      config,
      schema: {
        tags,
        description:
          'Hands the whole file to what opened the session and answers 202 at once; read the session until it is `done` or `failed`. Asking again answers how it goes. 409 `upload_incomplete` before every byte is in.',
        params: IdParams,
        response: { 202: UploadSessionSchema, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const view = deps.uploadSessions.finish(request.params.id, callerOf(request));
        return reply.code(202).send(sessionOut(view));
      } catch (error) {
        return sendSessionError(reply, error);
      }
    },
  );
}
