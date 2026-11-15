import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  effectiveSettings,
  matchPlate,
  plateBaseName,
  sameObjectBases,
} from '@plastic-barrel/core';
import {
  type AccountRepository,
  FileStorageError,
  type FileStore,
  GCODE_KIND,
  type PlateFileRepository,
  type PlateRepository,
  type PlateUploadRepository,
  type PrinterModelRepository,
  type SettingsRepository,
  type SlicerEndpointRepository,
  type SlicerPlateLinkRepository,
  type StoredFile,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { sendFileError } from '../files.ts';
import { type AttachResult, ProjectRefusedError, type ProjectService } from '../projects.ts';
import { ErrorBody } from '../schemas.ts';
import type { SlicerPlugin } from '../slicer-plugin.ts';
import {
  PART_BYTES,
  type SessionCaller,
  UploadSessionError,
  type UploadSessions,
} from '../upload-sessions.ts';
import type { ReceiveResult, UploadService } from '../uploads.ts';
import { ProjectCheckSchema } from './plate-projects.ts';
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

const PlateRef = Type.Object({
  plateId: Type.String({ format: 'uuid' }),
  plateName: Type.String(),
});

const LookupSchema = Type.Object({
  linked: Type.Union(
    [Type.Intersect([Type.Object({ id: Type.String({ format: 'uuid' }) }), PlateRef]), Type.Null()],
    {
      description: 'The plate the slicer plate is linked to for this profile; null without a link.',
    },
  ),
  proposed: Type.Union([PlateRef, Type.Null()], {
    description:
      'The plate the farm would propose for the file: by its name or the file its newest version came from, else the one plate whose newest version has these objects; null when none or several fit.',
  }),
  plates: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      name: Type.String(),
      newestVersion: Type.Union([Type.Integer(), Type.Null()]),
    }),
    { description: 'The active plates of the address’s profile, by name.' },
  ),
});

const SessionResultSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal('waiting'),
      Type.Literal('version_added'),
      Type.Literal('already'),
    ]),
    uploadId: Type.Optional(Type.String({ format: 'uuid' })),
    versionId: Type.Optional(Type.String({ format: 'uuid' })),
    plateName: Type.Optional(Type.String()),
    versionNumber: Type.Optional(Type.Integer()),
  },
  {
    description:
      'What became of the file: `waiting` with `uploadId`, `version_added` or `already` with `versionId`, `plateName` and `versionNumber`.',
  },
);

const ProjectResultSchema = Type.Object(
  {
    state: Type.Union([Type.Literal('attached'), Type.Literal('mismatch')]),
    check: ProjectCheckSchema,
  },
  {
    description:
      'What became of a project: `attached`, or `mismatch` when it needed `accept=mismatch`, with what the farm found (as `POST /api/plate-versions/{id}/project/check`).',
  },
);

const ProjectSessionBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 255 }),
  sizeBytes: Type.Integer({ minimum: 1 }),
  accept: Type.Optional(Type.Literal('mismatch')),
  plate: Type.Optional(Type.Integer({ minimum: 1 })),
});

const ZIP = [0x50, 0x4b, 0x03, 0x04];

/** What a slicer reads in a finished session's `result`. */
function farmResult(result: ReceiveResult) {
  switch (result.kind) {
    case 'waiting':
      return { kind: result.kind, uploadId: result.upload.id };
    case 'version_added':
      return {
        kind: result.kind,
        versionId: result.version.id,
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
    plates: Pick<PlateRepository, 'list' | 'get' | 'version'>;
    plateFiles: Pick<PlateFileRepository, 'objects'>;
    uploads: Pick<PlateUploadRepository, 'lastFileNames' | 'get'>;
    projects: ProjectService;
    slicerLinks: Pick<SlicerPlateLinkRepository, 'find'>;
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
    '/slicer/:segment/farm/plate-links/lookup',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'What a farm plugin shows before it sends a slicer plate: the farm plate it is linked to for the address’s profile, the plate the farm would propose for the file (by `fileName`, or by `objects`, the plate’s object names in the slicer), and the active plates of the profile. Reads nothing else. 403 `invalid_slicer_key` without the address’s key, before the body is read.',
        params: Params,
        body: Type.Object({
          projectName: Type.String({ minLength: 1, maxLength: 255 }),
          plateKey: Type.String({ minLength: 1, maxLength: 255 }),
          fileName: Type.String({ maxLength: 255 }),
          objects: Type.Array(Type.String({ maxLength: 255 }), { maxItems: 1000 }),
        }),
        response: { 200: LookupSchema, 403: ErrorBody },
      },
    },
    async (request) => {
      const { endpoint } = addressOf(request);
      const { projectName, plateKey, fileName, objects } = request.body;
      const profileId = endpoint.printerProfileId;
      const plates = (await deps.plates.list())
        .filter((plate) => !plate.archived && plate.printerProfileId === profileId)
        .sort((a, b) => a.name.localeCompare(b.name));
      const nameOf = (id: string) => plates.find((plate) => plate.id === id)?.name;
      const link = await deps.slicerLinks.find({
        printerProfileId: profileId,
        projectName,
        plateKey,
      });
      const linkedName = link === null ? undefined : nameOf(link.plateId);
      let proposedId = matchPlate(
        plateBaseName(fileName),
        plates,
        profileId,
        await deps.uploads.lastFileNames(),
      );
      if (proposedId === null && objects.length > 0) {
        const fitting: string[] = [];
        for (const plate of plates) {
          const newest = plate.versions.at(-1);
          if (newest === undefined) continue;
          const names = (await deps.plateFiles.objects(newest.id)).map((object) => object.name);
          if (sameObjectBases(objects, names)) fitting.push(plate.id);
        }
        proposedId = fitting.length === 1 ? (fitting[0] ?? null) : null;
      }
      const proposedName = proposedId === null ? undefined : nameOf(proposedId);
      return {
        linked:
          link === null || linkedName === undefined
            ? null
            : { id: link.id, plateId: link.plateId, plateName: linkedName },
        proposed:
          proposedId === null || proposedName === undefined
            ? null
            : { plateId: proposedId, plateName: proposedName },
        plates: plates.map((plate) => ({
          id: plate.id,
          name: plate.name,
          newestVersion: plate.versions.at(-1)?.number ?? null,
        })),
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
          'Opens an upload session for a gcode through the address. `sizeBytes` is what will be sent, `plainSizeBytes` the gcode itself: equal for `identity`, the unpacked size for `gzip`. Send the parts to `PATCH /slicer/{segment}/farm/sessions/{id}`, then finish it; the file is then handled as by `POST /slicer/{segment}/api/files/local`, and `print` marks it "Upload and print" without starting anything. A file sent from a slicer plate names it in `slicerPlate`; for an owner with `files.confirm`, `target`, `autoVersion` and `remember` decide where it goes, and they are ignored otherwise. 413 `file_too_large` for a plain size over the farm’s `gcodeMaxMiB`, 507 `storage_full` when the disk has no room for it, 403 `invalid_slicer_key` with a wrong key, before the body is read.',
        params: Params,
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 255 }),
          sizeBytes: Type.Integer({ minimum: 1 }),
          plainSizeBytes: Type.Integer({ minimum: 1 }),
          encoding: Type.Union([Type.Literal('identity'), Type.Literal('gzip')]),
          print: Type.Boolean(),
          slicerPlate: Type.Optional(
            Type.Object(
              {
                projectName: Type.String({ minLength: 1, maxLength: 255 }),
                plateKey: Type.String({ minLength: 1, maxLength: 255 }),
              },
              { description: 'The plate of the slicer project the file was sliced from.' },
            ),
          ),
          target: Type.Optional(
            Type.Union(
              [
                Type.Object({ plateId: Type.String({ format: 'uuid' }) }),
                Type.Object({ newPlateName: Type.String({ minLength: 1, maxLength: 200 }) }),
              ],
              {
                description:
                  'Where the file goes: a plate of the address’s profile or a new plate. Left out, the farm decides as for any slicer upload.',
              },
            ),
          ),
          autoVersion: Type.Optional(
            Type.Boolean({
              description:
                'With a target: make the version at once when the file fits the plate’s newest version, or make the new plate when every object finds its part.',
            }),
          ),
          remember: Type.Optional(
            Type.Boolean({
              description: 'With a target: link the slicer plate to it, or move its link there.',
            }),
          ),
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
      const { name, sizeBytes, plainSizeBytes, encoding, print, slicerPlate } = request.body;
      // Picking the plate, the version and the link confirms a file: without that right the
      // choice is ignored and the linked plate is only proposed.
      const decides = owner.permissions.includes('files.confirm');
      const sentFrom =
        slicerPlate === undefined
          ? {}
          : {
              slicerPlate: {
                ...slicerPlate,
                target: decides ? (request.body.target ?? null) : null,
                autoVersion: decides && request.body.autoVersion === true,
                remember: decides && request.body.remember === true,
              },
            };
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
              ...sentFrom,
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
            Type.Object({
              result: Type.Union([SessionResultSchema, ProjectResultSchema, Type.Null()]),
            }),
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

  /**
   * Opens a session for a project 3MF as the address's owner, attached at the finish by `attach`:
   * the project design's session routes, through the address.
   */
  async function openProjectSession(
    request: FastifyRequest<{ Body: Static<typeof ProjectSessionBody> }>,
    reply: FastifyReply,
    attach: (
      file: StoredFile,
      options: { accept: boolean; plate?: number; by: string | null },
    ) => Promise<AttachResult>,
  ) {
    const { endpoint, owner } = addressOf(request);
    const { name, sizeBytes, accept, plate } = request.body;
    const maxBytes = await deps.projects.maxBytes();
    if (sizeBytes > maxBytes) {
      return reply
        .code(413)
        .send(fail('file_too_large', `The file is larger than ${maxBytes} bytes`));
    }
    const options = {
      accept: accept === 'mismatch',
      ...(plate === undefined ? {} : { plate }),
      by: owner.id,
    };
    try {
      const opened = await deps.uploadSessions.open({
        owner: owner.id,
        permission: 'files.upload',
        scope: scopeOf(endpoint.id),
        name,
        sizeBytes,
        head: {
          bytes: ZIP.length,
          check: (head) =>
            ZIP.every((byte, i) => head[i] === byte)
              ? null
              : { status: 415, code: 'not_3mf', message: 'This is not a 3MF project' },
        },
        finish: async (bytes) => {
          try {
            const result = await attach(await deps.projects.store(bytes), options);
            return { state: result.kind, check: result.check };
          } catch (error) {
            if (error instanceof ProjectRefusedError) {
              throw new UploadSessionError(415, error.code, error.message);
            }
            throw error;
          }
        },
      });
      return reply.code(201).send(sessionOut(opened));
    } catch (error) {
      if (error instanceof FileStorageError) return sendFileError(reply, error);
      return sendSessionError(reply, error);
    }
  }

  const VersionParams = Type.Object({
    segment: Type.String({ maxLength: 64 }),
    id: Type.String({ format: 'uuid' }),
  });

  api.post(
    '/slicer/:segment/farm/plate-versions/:id/project/sessions',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'Opens a session for the slicer project of a plate version of the address’s profile that has none, as `POST /api/plate-versions/{id}/project/sessions` does and as the address’s owner. Read the session through `GET /slicer/{segment}/farm/sessions/{id}`; once `done`, `result` is `{ state, check }`. 404 for a version of another profile, 409 `project_exists` for a version with a project, 403 `invalid_slicer_key` with a wrong key, before the body is read.',
        params: VersionParams,
        body: ProjectSessionBody,
        response: {
          201: UploadSessionSchema,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { endpoint } = addressOf(request);
      const version = await deps.plates.version(request.params.id);
      const plate = version === null ? null : await deps.plates.get(version.plateId);
      if (version === null || plate?.printerProfileId !== endpoint.printerProfileId) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      if ((await deps.projects.project(version.id)) !== null) {
        return reply
          .code(409)
          .send(fail('project_exists', 'The version has a slicer project already'));
      }
      return openProjectSession(request, reply, (file, options) =>
        deps.projects.attachToVersion(version.id, file, options),
      );
    },
  );

  api.post(
    '/slicer/:segment/farm/uploads/:id/project/sessions',
    {
      config,
      onRequest,
      schema: {
        tags,
        description:
          'Opens a session for the slicer project of a waiting upload that came through this address, as `POST /api/uploads/{id}/project/sessions` does and as the address’s owner; confirming the upload moves the project to the version. 404 for an upload of another address, 409 `upload_decided` for one confirmed or discarded, 403 `missing_permission` to replace a project without `files.confirm`, 403 `invalid_slicer_key` with a wrong key, before the body is read.',
        params: VersionParams,
        body: ProjectSessionBody,
        response: {
          201: UploadSessionSchema,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
          413: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { endpoint, owner } = addressOf(request);
      const upload = await deps.uploads.get(request.params.id);
      if (upload === null || upload.slicerEndpointId !== endpoint.id) {
        return reply.code(404).send(fail('upload_not_found', 'No such upload'));
      }
      if (upload.state !== 'waiting') {
        return reply
          .code(409)
          .send(fail('upload_decided', `The upload is ${upload.state} already`));
      }
      if (upload.projectSha256 !== null && !owner.permissions.includes('files.confirm')) {
        return reply
          .code(403)
          .send(
            fail(
              'missing_permission',
              'Replacing a slicer project needs the files.confirm permission',
            ),
          );
      }
      return openProjectSession(request, reply, (file, options) =>
        deps.projects.attachToUpload(upload.id, file, options),
      );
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
