import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type {
  AccountRepository,
  FileStore,
  SettingsRepository,
  SlicerEndpointRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';
import type { UploadService } from '../uploads.ts';
import { receiveGcode, sendGcodeError } from './uploads.ts';

const Params = Type.Object({ segment: Type.String({ maxLength: 64 }) });

/** The OctoPrint version a slicer is told, the one whose upload API this follows. */
const VERSION = { api: '0.1', server: '1.10.0', text: 'OctoPrint 1.10.0' };

/** A form field OctoPrint reads as true. */
const truthy = (value: string | undefined) => value === 'true' || value === '1';

/**
 * The part of the OctoPrint API that slicers use for "Upload" and "Upload and print" (M2b spec
 * 2.6), at `/slicer/<endpoint>/`. The address and the key in `X-Api-Key` name a person's address for
 * a printer profile (personal slicer addresses design); a file is stored as a plain upload sent by that
 * person, and nothing starts. The endpoint answers nothing else.
 */
export function slicerRoutes(
  app: FastifyInstance,
  deps: {
    slicerEndpoints: SlicerEndpointRepository;
    accounts: Pick<AccountRepository, 'getUser'>;
    uploadService: UploadService;
    files: FileStore;
    settings: SettingsRepository;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['slicer'];
  // The key is the address's own credential: no session or token is asked for.
  const config = { permission: null };

  /** The address of this segment and key, while its owner may upload files; else null. */
  async function endpointOf(request: FastifyRequest<{ Params: { segment: string } }>) {
    const header = request.headers['x-api-key'];
    const key = Array.isArray(header) ? header[0] : header;
    if (key === undefined || key === '') return null;
    const endpoint = await deps.slicerEndpoints.verify(request.params.segment, key);
    if (endpoint === null) return null;
    const owner = await deps.accounts.getUser(endpoint.userId);
    return owner?.permissions.includes('files.upload') === true ? endpoint : null;
  }

  function refuse(reply: FastifyReply): FastifyReply {
    return reply
      .code(403)
      .send(fail('invalid_slicer_key', 'Wrong address or key for a slicer endpoint'));
  }

  api.get(
    '/slicer/:segment/api/version',
    {
      config,
      schema: {
        tags,
        description:
          'What a slicer asks to test the connection: the OctoPrint version this endpoint speaks. 403 `invalid_slicer_key` without the endpoint’s key in `X-Api-Key`.',
        params: Params,
        response: {
          200: Type.Object({ api: Type.String(), server: Type.String(), text: Type.String() }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) => ((await endpointOf(request)) === null ? refuse(reply) : VERSION),
  );

  api.post(
    '/slicer/:segment/api/files/local',
    {
      config,
      schema: {
        tags,
        description:
          'Takes a file from a slicer as OctoPrint does: a form with the gcode in `file` and, for "Upload and print", `print=true`; `select` and `path` are ignored. The file becomes an upload of the endpoint’s printer profile, or the next version of its plate when it matches; with `print=true` the notification about it links to the start, and nothing starts. 403 `invalid_slicer_key` with a wrong key, before the file is read; 413 and 415 as for `POST /api/uploads`.',
        params: Params,
        response: {
          201: Type.Object({
            done: Type.Boolean(),
            files: Type.Object({
              local: Type.Object({ name: Type.String(), origin: Type.Literal('local') }),
            }),
          }),
          400: ErrorBody,
          403: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const endpoint = await endpointOf(request);
      if (endpoint === null) return refuse(reply);
      const { received, error, refusal } = await receiveGcode(request, deps);
      if (received === null || error !== null) {
        if (error === null) throw new Error('A refused upload without an error');
        return sendGcodeError(reply, error, refusal);
      }
      const name = received.name ?? 'upload.gcode';
      await deps.slicerEndpoints.touch(endpoint.id, deps.clock.now());
      await deps.uploadService.receive(received.file, {
        name,
        source: 'slicer',
        by: endpoint.userId,
        endpoint: { id: endpoint.id, profileId: endpoint.printerProfileId },
        printRequested: truthy(received.fields.print),
      });
      return reply
        .code(201)
        .send({ done: true, files: { local: { name, origin: 'local' as const } } });
    },
  );
}
