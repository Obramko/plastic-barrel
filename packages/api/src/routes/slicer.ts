import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type {
  AccountRepository,
  FileStore,
  SettingsRepository,
  SlicerEndpoint,
  SlicerEndpointRepository,
  UserRecord,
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

/**
 * What `GET /server/info` answers: Moonraker v0.11.0 (API 1.5.0), the release whose upload API the
 * Moonraker routes follow, with Klipper ready. OrcaSlicer's "Test" needs `klippy_state`, PrusaSlicer's
 * needs `moonraker_version` as a string.
 */
const MOONRAKER_INFO = {
  klippy_connected: true as const,
  klippy_state: 'ready' as const,
  components: [] as string[],
  failed_components: [] as string[],
  registered_directories: ['gcodes'],
  warnings: [] as string[],
  websocket_count: 0,
  moonraker_version: 'v0.11.0',
  api_version: [1, 5, 0],
  api_version_string: '1.5.0',
};

/** The one storage root a Moonraker client is offered: the farm keeps files in one place. */
const ROOTS = [{ name: 'gcodes', path: '/gcodes', permissions: 'rw' }];

/**
 * The address of the request's segment and `X-Api-Key`, and its owner, while the owner may upload
 * files; else null. Every route under a slicer address asks this before it reads a body.
 */
export async function slicerAddressOf(
  request: FastifyRequest<{ Params: { segment: string } }>,
  deps: { slicerEndpoints: SlicerEndpointRepository; accounts: Pick<AccountRepository, 'getUser'> },
): Promise<{ endpoint: SlicerEndpoint; owner: UserRecord } | null> {
  const header = request.headers['x-api-key'];
  const key = Array.isArray(header) ? header[0] : header;
  if (key === undefined || key === '') return null;
  const endpoint = await deps.slicerEndpoints.verify(request.params.segment, key);
  if (endpoint === null) return null;
  const owner = await deps.accounts.getUser(endpoint.userId);
  if (owner === null || !owner.permissions.includes('files.upload')) {
    return null;
  }
  return { endpoint, owner };
}

/** The answer to a wrong address or key, the same on every route under a slicer address. */
export function refuseSlicerKey(reply: FastifyReply): FastifyReply {
  return reply
    .code(403)
    .send(fail('invalid_slicer_key', 'Wrong address or key for a slicer endpoint'));
}

/** A form field OctoPrint reads as true. */
const truthy = (value: string | undefined) => value === 'true' || value === '1';

/**
 * The parts of the OctoPrint and Moonraker APIs that slicers use for "Upload" and "Upload and print"
 * (M2b spec 2.6, slicer Moonraker API design), at `/slicer/<endpoint>/`. The address and the key in
 * `X-Api-Key` name a person's address for a printer profile (personal slicer addresses design); a file
 * is stored as a plain upload sent by that person, and nothing starts. The endpoint answers nothing else.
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

  const endpointOf = async (request: FastifyRequest<{ Params: { segment: string } }>) =>
    (await slicerAddressOf(request, deps))?.endpoint ?? null;
  const refuse = refuseSlicerKey;

  /**
   * Stores the file a slicer's form carries as an upload of the address, both APIs alike. Answers what
   * the route reports back, or null once it has sent a refusal: 403 before the form is read, else the
   * storage error.
   */
  async function take(
    request: FastifyRequest<{ Params: { segment: string } }>,
    reply: FastifyReply,
  ): Promise<{ name: string; sizeBytes: number; at: Date; printRequested: boolean } | null> {
    const endpoint = await endpointOf(request);
    if (endpoint === null) {
      refuse(reply);
      return null;
    }
    const { received, error, refusal } = await receiveGcode(request, deps);
    if (received === null || error !== null) {
      if (error === null) throw new Error('A refused upload without an error');
      sendGcodeError(reply, error, refusal);
      return null;
    }
    const name = received.name ?? 'upload.gcode';
    const printRequested = truthy(received.fields.print);
    const at = deps.clock.now();
    await deps.slicerEndpoints.touch(endpoint.id, at);
    await deps.uploadService.receive(received.file, {
      name,
      source: 'slicer',
      by: endpoint.userId,
      endpoint: { id: endpoint.id, profileId: endpoint.printerProfileId },
      printRequested,
    });
    return { name, sizeBytes: received.file.sizeBytes, at, printRequested };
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
      const taken = await take(request, reply);
      if (taken === null) return reply;
      return reply
        .code(201)
        .send({ done: true, files: { local: { name: taken.name, origin: 'local' as const } } });
    },
  );

  api.get(
    '/slicer/:segment/server/info',
    {
      config,
      schema: {
        tags,
        description:
          'What a slicer with host type "Moonraker" asks to test the connection, before every upload too: the Moonraker version this endpoint speaks, with Klipper ready. 403 `invalid_slicer_key` without the endpoint’s key in `X-Api-Key`.',
        params: Params,
        response: {
          200: Type.Object({
            result: Type.Object({
              klippy_connected: Type.Literal(true),
              klippy_state: Type.Literal('ready'),
              components: Type.Array(Type.String()),
              failed_components: Type.Array(Type.String()),
              registered_directories: Type.Array(Type.String()),
              warnings: Type.Array(Type.String()),
              websocket_count: Type.Integer(),
              moonraker_version: Type.String(),
              api_version: Type.Array(Type.Integer()),
              api_version_string: Type.String(),
            }),
          }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) =>
      (await endpointOf(request)) === null ? refuse(reply) : { result: MOONRAKER_INFO },
  );

  api.get(
    '/slicer/:segment/server/files/roots',
    {
      config,
      schema: {
        tags,
        description:
          'The storage roots a Moonraker client may upload to: only `gcodes`. 403 `invalid_slicer_key` with a wrong key.',
        params: Params,
        response: {
          200: Type.Object({
            result: Type.Array(
              Type.Object({ name: Type.String(), path: Type.String(), permissions: Type.String() }),
            ),
          }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) =>
      (await endpointOf(request)) === null ? refuse(reply) : { result: ROOTS },
  );

  api.post(
    '/slicer/:segment/server/files/upload',
    {
      config,
      schema: {
        tags,
        description:
          'Takes a file from a slicer as Moonraker does: a form with the gcode in `file` and, for "Upload and print", `print=true`; `root`, `path`, `checksum` and `plateindex` are ignored. The file is handled as by `POST /slicer/{segment}/api/files/local`, and nothing starts: `print_queued` is true when `print=true`, since the file waits for a person to start it, and `print_started` is always false. The answer has no `result` envelope, as Moonraker sends it. 403 `invalid_slicer_key` with a wrong key, before the file is read; 413 and 415 as for `POST /api/uploads`.',
        params: Params,
        response: {
          201: Type.Object({
            item: Type.Object({
              path: Type.String(),
              root: Type.Literal('gcodes'),
              modified: Type.Number({ description: 'Unix time in seconds.' }),
              size: Type.Integer(),
              permissions: Type.Literal('rw'),
            }),
            print_started: Type.Literal(false),
            print_queued: Type.Boolean(),
            action: Type.Literal('create_file'),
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
      const taken = await take(request, reply);
      if (taken === null) return reply;
      return reply.code(201).send({
        item: {
          path: taken.name,
          root: 'gcodes' as const,
          modified: taken.at.getTime() / 1000,
          size: taken.sizeBytes,
          permissions: 'rw' as const,
        },
        print_started: false as const,
        print_queued: taken.printRequested,
        action: 'create_file' as const,
      });
    },
  );

  api.post(
    '/slicer/:segment/printer/print/start',
    {
      config,
      schema: {
        tags,
        description:
          'Answers a Moonraker client that asks to start the file it sent, and starts nothing: a file from a slicer waits for a person. 403 `invalid_slicer_key` with a wrong key.',
        params: Params,
        response: { 200: Type.Object({ result: Type.Literal('ok') }), 403: ErrorBody },
      },
    },
    async (request, reply) =>
      (await endpointOf(request)) === null ? refuse(reply) : { result: 'ok' as const },
  );
}
