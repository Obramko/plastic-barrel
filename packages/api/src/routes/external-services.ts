import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock, FarmRuntime } from '@plastic-barrel/core';
import {
  type ExternalService,
  ExternalServiceError,
  type ExternalServiceRepository,
  type FarmSecretRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { type SpoolmanClient, sendsLoginInClear } from '../spoolman-client.ts';
import type { ServerSpoolmanDirectory, SpoolmanTarget } from '../spoolman-directory.ts';

const NotFound = fail('external_service_not_found', 'No such external service');
const SPOOLMAN_EXISTS =
  'The farm already has a Spoolman. Filament and spool numbers of two Spoolman instances overlap, so the farm works with one.';

const ServiceUrl = Type.String({
  minLength: 1,
  maxLength: 2048,
  pattern: '^https?://',
  description:
    'The address the server calls, such as `http://10.0.0.5:7912`; a path in it is kept. Any address is allowed. A login or password in the address is refused: they have their own fields.',
});
const Username = Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()], {
  description: 'The HTTP Basic login the server sends; null for none.',
});
const Password = Type.String({
  maxLength: 500,
  description:
    'The HTTP Basic password. It is stored as a farm secret and never sent back; empty or left out keeps the stored one, and `DELETE …/password` clears it.',
});

const ServiceSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  type: Type.Literal('spoolman'),
  name: Type.String(),
  url: Type.String(),
  username: Type.Union([Type.String(), Type.Null()]),
  passwordSet: Type.Boolean({
    description: 'Whether a password is stored; the password itself is never sent.',
  }),
  insecure: Type.Boolean({
    description:
      'A login is set and the address is plain `http://` outside a private network, so the password travels as plain text.',
  }),
});

const SpoolmanState = Type.Object({
  status: Type.Union(
    [
      Type.Literal('unconfigured'),
      Type.Literal('available'),
      Type.Literal('unavailable'),
      Type.Literal('rejected'),
    ],
    {
      description:
        '`unconfigured` while the farm has no Spoolman, `unavailable` when it did not answer the last read, `rejected` when it refused the login or password (401 or 403); the last lists stay in use meanwhile.',
    },
  ),
  readAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When a list was last read; null before the first read.',
  }),
  filaments: Type.Union([Type.Integer(), Type.Null()], {
    description: 'How many filaments the last list held; null before the first read.',
  }),
  spools: Type.Union([Type.Integer(), Type.Null()], {
    description: 'How many spools that are not archived the last list held; null as above.',
  }),
});

const PrinterCheck = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  check: Type.Union([Type.Literal('same'), Type.Literal('other'), Type.Literal('unknown')], {
    description:
      '`same` when a spool reads the same through the printer as in the farm’s Spoolman, `other` when it does not (the printer has the warning `spoolman_mismatch` and its spool reaches the scheduler without a filament id), `unknown` when either side could not be asked.',
  }),
});

function serviceOut(service: ExternalService, passwordSet: boolean) {
  return {
    id: service.id,
    type: service.type,
    name: service.name,
    url: service.url,
    username: service.username,
    passwordSet,
    insecure: sendsLoginInClear(service.url, service.username),
  };
}

export interface ExternalServiceDeps {
  externalServices: ExternalServiceRepository;
  spoolman: ServerSpoolmanDirectory;
  /** Checks an address before it is saved; throws when it is not one the server can call. */
  checkSpoolmanAddress: (url: string) => Promise<void>;
  /** A client for a target, for the connection test. */
  connectSpoolman: (target: SpoolmanTarget) => SpoolmanClient;
  /** Runs after the farm's Spoolman was added, changed or removed. */
  onSpoolmanChanged: () => Promise<void>;
  farm: FarmRuntime;
  /** Where the Spoolman password is kept (`spoolman_password`). */
  secrets: FarmSecretRepository;
  clock: Clock;
}

/**
 * The External services tab of Farm settings (M2a plan R2): the farm's one Spoolman. Everyone
 * signed in reads it; `settings.manage` adds, changes, tests and removes it, which chooses an
 * address the server calls.
 */
export function externalServiceRoutes(app: FastifyInstance, deps: ExternalServiceDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['external services'];
  const manage = { permission: 'settings.manage' } as const;

  async function addressRefused(url: string): Promise<string | null> {
    try {
      await deps.checkSpoolmanAddress(url);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'The address is refused';
    }
  }

  async function changed(): Promise<void> {
    await deps.spoolman.reload();
    await deps.onSpoolmanChanged();
  }

  const passwordSet = async () => (await deps.secrets.updatedAt('spoolman_password')) !== null;
  const out = async (service: ExternalService) => serviceOut(service, await passwordSet());

  /** Stores a new password; an empty or missing one keeps the stored password. */
  async function keepPassword(password: string | undefined): Promise<boolean> {
    if (password === undefined || password === '') return false;
    await deps.secrets.set('spoolman_password', password, deps.clock.now());
    return true;
  }

  api.get(
    '/api/external-services',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags,
        description:
          'The farm’s external services, the state of its Spoolman (whether it answers, when its lists were last read and how many filaments and spools they hold) and whether each printer uses it; a kiosk that shows part of the farm hears of its own printers only. Reading this asks Spoolman when the cached lists are older than a minute.',
        response: {
          200: Type.Object({
            services: Type.Array(ServiceSchema),
            spoolman: SpoolmanState,
            printers: Type.Array(PrinterCheck, {
              description: 'Every printer that reports Spoolman, with whether it uses the farm’s.',
            }),
          }),
        },
      },
    },
    async (request) => {
      await deps.spoolman.filaments();
      await deps.spoolman.spools();
      const read = deps.spoolman.lastRead();
      // A kiosk that shows part of the farm hears of its own printers only.
      const shows = shownBy(request.principal);
      const names = new Map(
        deps.farm
          .views()
          .filter((view) => showsPrinter(shows, view))
          .map((view) => [view.id, view.name]),
      );
      return {
        printers: deps.farm
          .spoolmanChecks()
          .filter(({ printerId }) => names.has(printerId))
          .map(({ printerId, check }) => ({
            id: printerId,
            name: names.get(printerId) ?? '',
            check,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        services: await Promise.all((await deps.externalServices.list()).map(out)),
        spoolman: {
          status: deps.spoolman.status(),
          readAt: read.at?.toISOString() ?? null,
          filaments: read.filaments,
          spools: read.spools,
        },
      };
    },
  );

  api.post(
    '/api/external-services',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds the farm’s Spoolman, with an optional HTTP Basic login and password. A second one is refused with 409 `spoolman_exists`: filament and spool numbers of two Spoolman instances overlap. An address that is not `http` or `https`, or one with a login in it, answers 400 `spoolman_address_refused`.',
        body: Type.Object({
          type: Type.Literal('spoolman'),
          name: Type.String({ minLength: 1, maxLength: 100 }),
          url: ServiceUrl,
          username: Type.Optional(Username),
          password: Type.Optional(Password),
        }),
        response: { 201: ServiceSchema, 400: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = await addressRefused(request.body.url);
      if (refused !== null) {
        return reply.code(400).send(fail('spoolman_address_refused', refused));
      }
      const { password, ...fields } = request.body;
      let created: ExternalService;
      try {
        created = await deps.externalServices.create(fields);
      } catch (error) {
        if (error instanceof ExternalServiceError) {
          return reply.code(409).send(fail('spoolman_exists', SPOOLMAN_EXISTS));
        }
        throw error;
      }
      await keepPassword(password);
      await changed();
      return reply.code(201).send(await out(created));
    },
  );

  api.patch(
    '/api/external-services/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes a service’s name, address, login or password; fields left out stay, and an empty password keeps the stored one. A new address or login drops the cached lists and the stored password, unless a new password comes with it.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
          url: Type.Optional(ServiceUrl),
          username: Type.Optional(Username),
          password: Type.Optional(Password),
        }),
        response: { 200: ServiceSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const before = await deps.externalServices.get(request.params.id);
      if (before === null) return reply.code(404).send(NotFound);
      if (request.body.url !== undefined) {
        const refused = await addressRefused(request.body.url);
        if (refused !== null) {
          return reply.code(400).send(fail('spoolman_address_refused', refused));
        }
      }
      const { password, ...fields } = request.body;
      const after = await deps.externalServices.update(request.params.id, fields);
      if (after === null) return reply.code(404).send(NotFound);
      const newPassword = await keepPassword(password);
      const moved = after.url !== before.url || after.username !== before.username;
      // The stored password was given for the old address and login; it never follows them.
      if (moved && !newPassword) await deps.secrets.clear('spoolman_password');
      if (moved || newPassword) await changed();
      return out(after);
    },
  );

  api.delete(
    '/api/external-services/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Removes a service. Without a Spoolman, colour rules by filament fall back to what is known without it.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.externalServices.delete(request.params.id))) {
        return reply.code(404).send(NotFound);
      }
      await deps.secrets.clear('spoolman_password');
      await changed();
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/external-services/:id/password',
    {
      config: manage,
      schema: {
        tags,
        description: 'Clears the stored HTTP Basic password; the login stays.',
        params: IdParams,
        response: { 200: ServiceSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const service = await deps.externalServices.get(request.params.id);
      if (service === null) return reply.code(404).send(NotFound);
      await deps.secrets.clear('spoolman_password');
      await changed();
      return out(service);
    },
  );

  api.post(
    '/api/external-services/:id/test',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Asks the service for its version with the stored login. Answers 200 either way: `ok` with Spoolman’s version, or the reason it failed (never the password).',
        params: IdParams,
        response: {
          200: Type.Object({
            ok: Type.Boolean(),
            version: Type.Union([Type.String(), Type.Null()]),
            error: Type.Union([Type.String(), Type.Null()]),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const service = await deps.externalServices.get(request.params.id);
      if (service === null) return reply.code(404).send(NotFound);
      try {
        const password =
          service.username === null ? null : await deps.secrets.get('spoolman_password');
        const { version } = await deps
          .connectSpoolman({ url: service.url, username: service.username, password })
          .info();
        return { ok: true, version, error: null };
      } catch (error) {
        return {
          ok: false,
          version: null,
          error: error instanceof Error ? error.message : 'Spoolman did not answer',
        };
      }
    },
  );
}
