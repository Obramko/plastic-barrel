import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import {
  type AccountRepository,
  FileStorageError,
  type FileStore,
  GCODE_KIND,
  type PrinterModelRepository,
  type SettingsRepository,
  type SlicerEndpointRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { sendFileError } from '../files.ts';
import { ErrorBody } from '../schemas.ts';
import type { SlicerPlugin } from '../slicer-plugin.ts';
import {
  PART_BYTES,
  type SessionCaller,
  UploadSessionError,
  type UploadSessions,
} from '../upload-sessions.ts';
import type { ReceiveResult, UploadService } from '../uploads.ts';
import { refuseSlicerKey, slicerAddressOf } from './slicer.ts';
import { sendSessionError, sessionOut, UploadSessionSchema } from './upload-sessions.ts';
import { gcodeHeadRefusal, gcodeSessionError, storeGcode } from './uploads.ts';

const MIB = 1024 * 1024;

const Params = Type.Object({ segment: Type.String({ maxLength: 64 }) });
const SessionParams = Type.Object({
  segment: Type.String({ maxLength: 64 }),
  id: Type.String({ format: 'uuid' }),
});

const FarmInfoSchema = Type.Object({
  pluginVersion: Type.Union([Type.String(), Type.Null()], {
    description: 'The version of the OrcaSlicer plugin this farm serves; null when it serves none.',
  }),
  language: Type.String({ description: 'The address owner’s language, such as `en` or `uk`.' }),
  profile: Type.Object(
    { id: Type.String({ format: 'uuid' }), name: Type.String() },
    { description: 'The printer profile of the address.' },
  ),
  canConfirm: Type.Boolean({
    description: 'Whether the address owner holds `files.confirm`.',
  }),
  partSizeBytes: Type.Integer({ description: 'The part size to send a session in.' }),
  maxPlainBytes: Type.Integer({
    description: 'The largest plain gcode the farm takes: its `gcodeMaxMiB` in bytes.',
  }),
});

const SessionResultSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal('waiting'),
      Type.Literal('version_added'),
      Type.Literal('already'),
    ]),
    uploadId: Type.Optional(Type.String({ format: 'uuid' })),
    plateName: Type.Optional(Type.String()),
    versionNumber: Type.Optional(Type.Integer()),
  },
  {
    description:
      'What became of the file: `waiting` with `uploadId`, `version_added` or `already` with `plateName` and `versionNumber`.',
  },
);

/** What a slicer reads in a finished session's `result`. */
function farmResult(result: ReceiveResult) {
  switch (result.kind) {
    case 'waiting':
      return { kind: result.kind, uploadId: result.upload.id };
    case 'version_added':
      return {
        kind: result.kind,
        plateName: result.plateName,
        versionNumber: result.version.number,
      };
    case 'already':
      return result;
  }
}

/**
 * The plain bytes of a gzip stream, failing with 413 `past_declared_size` past `limit` bytes, so a
 * small compressed file cannot fill the disk, and with 400 `not_gzip` when the bytes do not unpack.
 * Nothing is read before the result is: a failure always reaches its reader.
 */
function gunzipWithin(source: Readable, limit: number): Readable {
  async function* unpack() {
    const gunzip = createGunzip();
    source.on('error', (error) => gunzip.destroy(error));
    source.pipe(gunzip);
    let counted = 0;
    try {
      for await (const chunk of gunzip as AsyncIterable<Buffer>) {
        counted += chunk.length;
        if (counted > limit) {
          throw new UploadSessionError(
            413,
            'past_declared_size',
            `The file unpacks past the declared ${limit} bytes`,
          );
        }
        yield chunk;
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && code.startsWith('Z_')) {
        throw new UploadSessionError(400, 'not_gzip', 'The file does not unpack as gzip');
      }
      throw error;
    } finally {
      source.destroy();
      gunzip.destroy();
    }
  }
  return Readable.from(unpack(), { objectMode: false });
}

/**
 * The farm's own protocol under each slicer address (OrcaSlicer plugin design, "The routes under the
 * address"): what the farm tells a plugin, and gcode uploads in parts, compressed or not, which become
 * uploads of the address as one through `POST /slicer/{segment}/api/files/local` would. Every route
 * checks the address's key before it reads a body and acts as the address's owner. A session opened
 * here belongs to its address: another address or the session API finds no such session.
 */
export function slicerFarmRoutes(
  app: FastifyInstance,
  deps: {
    slicerEndpoints: SlicerEndpointRepository;
    accounts: Pick<AccountRepository, 'getUser'>;
    models: Pick<PrinterModelRepository, 'getProfile'>;
    settings: SettingsRepository;
    files: FileStore;
    uploadService: UploadService;
    uploadSessions: UploadSessions;
    slicerPlugin: SlicerPlugin | null;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['slicer'];
  // The key is the address's own credential: no session or token is asked for.
  const config = { permission: null };
  const onRequest = checkKey;

  /** The scope of an address's sessions: no other address and no cookie reaches them. */
  const scopeOf = (endpointId: string) => `slicer-endpoint:${endpointId}`;

  type Address = NonNullable<Awaited<ReturnType<typeof slicerAddressOf>>>;
  const addresses = new WeakMap<FastifyRequest, Address>();

  /**
   * Checks the key as the request arrives, before Fastify reads a body, and refuses a wrong one; the
   * handler then finds the address in `addressOf`.
   */
  async function checkKey(request: FastifyRequest, reply: FastifyReply) {
    const address = await slicerAddressOf(
      request as FastifyRequest<{ Params: { segment: string } }>,
      deps,
    );
    if (address === null) return refuseSlicerKey(reply);
    addresses.set(request, address);
  }

  function addressOf(request: FastifyRequest): Address {
    const address = addresses.get(request);
    if (address === undefined) throw new Error('A slicer farm route ran without its key check');
    return address;
  }

  /** The caller of a session request through its address. */
  function callerOf(request: FastifyRequest): SessionCaller {
    const address = addressOf(request);
    return {
      userId: address.owner.id,
      permissions: new Set(address.owner.permissions),
      scope: scopeOf(address.endpoint.id),
    };
  }

  api.get(
    '/slicer/:segment/farm/info',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'What a farm plugin asks when it connects: the plugin version the farm serves, the address owner’s language, the address’s printer profile, whether the owner may confirm files, the part size and the largest plain gcode the farm takes. Does not count as a file through the address. 403 `invalid_slicer_key` without the address’s key in `X-Api-Key`.',
        params: Params,
        response: { 200: FarmInfoSchema, 403: ErrorBody },
      },
    },
    async (request) => {
      const { endpoint, owner } = addressOf(request);
      const farm = await deps.settings.farm();
      const settings = effectiveSettings(farm, await deps.settings.user(owner.id));
      const profile = await deps.models.getProfile(endpoint.printerProfileId);
      return {
        pluginVersion: deps.slicerPlugin?.version ?? null,
        language: settings.language,
        profile: { id: endpoint.printerProfileId, name: profile?.name ?? '' },
        canConfirm: owner.permissions.includes('files.confirm'),
        partSizeBytes: PART_BYTES,
        maxPlainBytes: effectiveSettings(farm, {}).gcodeMaxMiB * MIB,
      };
    },
  );

  api.post(
    '/slicer/:segment/farm/sessions',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'Opens an upload session for a gcode through the address. `sizeBytes` is what will be sent, `plainSizeBytes` the gcode itself: equal for `identity`, the unpacked size for `gzip`. Send the parts to `PATCH /slicer/{segment}/farm/sessions/{id}`, then finish it; the file is then handled as by `POST /slicer/{segment}/api/files/local`, and `print` marks it "Upload and print" without starting anything. 413 `file_too_large` for a plain size over the farm’s `gcodeMaxMiB`, 507 `storage_full` when the disk has no room for it, 403 `invalid_slicer_key` with a wrong key, before the body is read.',
        params: Params,
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 255 }),
          sizeBytes: Type.Integer({ minimum: 1 }),
          plainSizeBytes: Type.Integer({ minimum: 1 }),
          encoding: Type.Union([Type.Literal('identity'), Type.Literal('gzip')]),
          print: Type.Boolean(),
        }),
        response: {
          201: UploadSessionSchema,
          400: ErrorBody,
          403: ErrorBody,
          413: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { endpoint, owner } = addressOf(request);
      const { name, sizeBytes, plainSizeBytes, encoding, print } = request.body;
      if (encoding === 'identity' && plainSizeBytes !== sizeBytes) {
        return reply
          .code(400)
          .send(fail('invalid_request', 'An identity session sends its plain size'));
      }
      const maxBytes = effectiveSettings(await deps.settings.farm(), {}).gcodeMaxMiB * MIB;
      if (plainSizeBytes > maxBytes) {
        return reply
          .code(413)
          .send(fail('file_too_large', `The file is larger than ${maxBytes} bytes`));
      }
      try {
        const opened = await deps.uploadSessions.open({
          owner: owner.id,
          permission: 'files.upload',
          scope: scopeOf(endpoint.id),
          name,
          sizeBytes,
          // The compressed bytes wait while the plain file is stored.
          ...(encoding === 'gzip' ? { roomBytes: sizeBytes + plainSizeBytes } : {}),
          // The head of a gzip session is compressed; its plain head is checked at the finish.
          ...(encoding === 'identity'
            ? { head: { bytes: GCODE_KIND.headBytes, check: gcodeHeadRefusal } }
            : {}),
          finish: async (bytes) => {
            const plain = encoding === 'gzip' ? gunzipWithin(bytes, plainSizeBytes) : bytes;
            const stored = await storeGcode(deps, plain);
            if ('refused' in stored) throw gcodeSessionError(stored);
            await deps.slicerEndpoints.touch(endpoint.id, deps.clock.now());
            const result = await deps.uploadService.receive(stored.file, {
              name,
              source: 'slicer',
              by: owner.id,
              endpoint: { id: endpoint.id, profileId: endpoint.printerProfileId },
              printRequested: print,
            });
            return farmResult(result);
          },
        });
        return reply.code(201).send(sessionOut(opened));
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        return sendSessionError(reply, error);
      }
    },
  );

  api.get(
    '/slicer/:segment/farm/sessions/:id',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'A session of this address, as `GET /api/upload-sessions/{id}`; once `done`, `result` says what became of the file. A session of another address answers 404.',
        params: SessionParams,
        response: {
          200: Type.Intersect([
            UploadSessionSchema,
            Type.Object({ result: Type.Union([SessionResultSchema, Type.Null()]) }),
          ]),
          403: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const caller = callerOf(request);
      try {
        return sessionOut(deps.uploadSessions.get(request.params.id, caller)) as never;
      } catch (error) {
        return sendSessionError(reply, error);
      }
    },
  );

  api.patch(
    '/slicer/:segment/farm/sessions/:id',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'A part of a session of this address, as `PATCH /api/upload-sessions/{id}`. 403 `invalid_slicer_key` with a wrong key, before the part is read.',
        params: SessionParams,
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
      const caller = callerOf(request);
      const body = request.body;
      const source = body instanceof Readable ? body : Readable.from([]);
      try {
        const view = await deps.uploadSessions.append(
          request.params.id,
          caller,
          request.query.offset,
          source,
        );
        return sessionOut(view);
      } catch (error) {
        return sendSessionError(reply, error);
      }
    },
  );

  api.post(
    '/slicer/:segment/farm/sessions/:id/finish',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'Finishes a session of this address, as `POST /api/upload-sessions/{id}/finish`: answers 202 at once; read the session until it is `done` or `failed`.',
        params: SessionParams,
        response: { 202: UploadSessionSchema, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const caller = callerOf(request);
      try {
        const view = deps.uploadSessions.finish(request.params.id, caller);
        return reply.code(202).send(sessionOut(view));
      } catch (error) {
        return sendSessionError(reply, error);
      }
    },
  );

  api.get(
    '/api/slicer-plugins/orcaslicer',
    {
      config: { permission: 'files.upload' },
      schema: {
        tags,
        description:
          'Downloads the plastic-barrel plugin for OrcaSlicer 2.5, one Python file that OrcaSlicer installs from **Install local plugin**. 404 when this server has no plugin file.',
        response: {
          200: {
            content: { 'text/x-python': { schema: { type: 'string' } } },
          },
          404: ErrorBody,
        },
      },
    },
    async (_request, reply) => {
      const plugin = deps.slicerPlugin;
      if (plugin === null) {
        return reply.code(404).send(fail('not_found', 'This server has no OrcaSlicer plugin'));
      }
      return reply
        .header('content-type', 'text/x-python; charset=utf-8')
        .header('content-disposition', `attachment; filename="${plugin.fileName}"`)
        .send(plugin.bytes.toString('utf8'));
    },
  );
}
