import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ErrorBody, fail } from '../errors.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import { DistributeRefused, type PrinterDistributions } from '../printer-distributions.ts';
import { IdParams } from '../schemas.ts';

const Holding = Type.Object({
  versionId: Type.String(),
  number: Type.Integer(),
  path: Type.String({ description: 'Where the file lies under `gcodes`.' }),
  adopted: Type.Boolean({ description: 'Whether the file was taken from this printer.' }),
  since: Type.String({ format: 'date-time', description: 'When the manager recorded the file.' }),
});

const TargetState = Type.Union([
  Type.Literal('waiting'),
  Type.Literal('sending'),
  Type.Literal('retry'),
  Type.Literal('done'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
  Type.Literal('dropped'),
]);

const Target = Type.Object({
  printerId: Type.String({ description: 'The printer that owns the folder.' }),
  state: TargetState,
  waitingFor: Type.Union(
    [Type.Literal('turn'), Type.Literal('print_end'), Type.Literal('online'), Type.Null()],
    {
      description: 'What a `waiting` folder waits for; null in any other state.',
    },
  ),
  sentBytes: Type.Number(),
  totalBytes: Type.Number(),
  retryAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  problem: Type.Union([Type.String(), Type.Null()], {
    description: 'Why it failed: `unavailable`, `checksum`, `in_use` and so on; null otherwise.',
  }),
});

const Overview = Type.Object({
  current: Type.Union(
    [
      Type.Object({ versionId: Type.String(), number: Type.Integer(), sizeBytes: Type.Number() }),
      Type.Null(),
    ],
    {
      description:
        'The version that goes to printers: the current one, else the newest while none can print; null without a file for printers.',
    },
  ),
  printers: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      folderOwnerId: Type.String({
        description: 'The printer whose folder this one uses, itself when it has its own.',
      }),
      holds: Type.Array(Holding),
      freeBytes: Type.Union([Type.Number(), Type.Null()]),
    }),
  ),
  distribution: Type.Union([
    Type.Object({
      id: Type.String(),
      versionId: Type.String(),
      startedBy: Type.Union([Type.String(), Type.Null()]),
      startedAt: Type.String({ format: 'date-time' }),
      targets: Type.Array(Target),
    }),
    Type.Null(),
  ]),
});

const OnePrinter = Type.Object({ printerId: Type.Optional(Type.String()) });

interface DistributionRouteDeps {
  service: PrinterDistributions;
  /** The printers, to keep a kiosk that shows part of the farm to its own. */
  farm: Pick<FarmRuntime, 'view'>;
}

/** Putting a plate's current version on printers ahead of a start (M2b spec 3.3). */
export function distributionRoutes(app: FastifyInstance, deps: DistributionRouteDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];
  const NotFound = fail('distribution_not_found', 'No such distribution');
  const { service } = deps;

  api.get(
    '/api/plates/:id/printers-with-files',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        summary: 'Which printers hold which version of a plate',
        description:
          'Every printer of the plate’s profile with the versions it holds, read against its folder while it is online, and the distribution that still has work to do.',
        params: IdParams,
        response: { 200: Overview, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const overview = await service.overview(request.params.id);
      if (overview === null) {
        return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      }
      return {
        ...overview,
        printers: overview.printers.map((printer) => ({
          ...printer,
          holds: printer.holds.map((held) => ({ ...held, since: held.since.toISOString() })),
        })),
        distribution:
          overview.distribution === null
            ? null
            : {
                ...overview.distribution,
                startedAt: overview.distribution.startedAt.toISOString(),
                targets: overview.distribution.targets.map((target) => ({
                  ...target,
                  retryAt: target.retryAt?.toISOString() ?? null,
                })),
              },
      };
    },
  );

  api.post(
    '/api/plates/:id/distribute',
    {
      config: { permission: 'files.distribute' },
      schema: {
        tags,
        summary: 'Send a plate’s current version to printers',
        description:
          'Each printer gets the file now, after its print or when it is back online. A folder several printers share gets it once. Refused with `no_space` for a printer short of space, `wrong_profile` and `no_marked_file`.',
        params: IdParams,
        body: Type.Object({ printerIds: Type.Array(Type.String(), { maxItems: 500 }) }),
        response: {
          201: Type.Object({ id: Type.String() }),
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        const id = await service.distribute({
          plateId: request.params.id,
          printerIds: request.body.printerIds,
          by: request.principal?.userId ?? null,
        });
        return await reply.code(201).send({ id });
      } catch (error) {
        if (!(error instanceof DistributeRefused)) throw error;
        const missing = error.code === 'plate_not_found' || error.code === 'printer_not_found';
        return reply.code(missing ? 404 : 409).send(fail(error.code, error.message));
      }
    },
  );

  api.post(
    '/api/distributions/:id/cancel',
    {
      config: { permission: 'files.distribute' },
      schema: {
        tags,
        summary: 'Stop what is unfinished',
        description:
          'Stops every unfinished printer of the distribution, files on their way included; with `printerId` only that printer’s folder.',
        params: IdParams,
        body: OnePrinter,
        response: { 200: Type.Object({ id: Type.String() }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await service.cancel(request.params.id, request.body.printerId ?? null);
      return found === null ? reply.code(404).send(NotFound) : { id: found.id };
    },
  );

  api.post(
    '/api/distributions/:id/retry',
    {
      config: { permission: 'files.distribute' },
      schema: {
        tags,
        summary: 'Try failed printers again',
        description: 'Puts every failed printer back in line; with `printerId` only that one.',
        params: IdParams,
        body: OnePrinter,
        response: { 200: Type.Object({ id: Type.String() }), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await service.retry(request.params.id, request.body.printerId ?? null);
      return found === null ? reply.code(404).send(NotFound) : { id: found.id };
    },
  );

  api.get(
    '/api/printers/receiving',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags: ['printers'],
        summary: 'Printers getting a file from a distribution now',
        description:
          'How far each file got. A printer here stays idle and can take a print; `distribution_changed` reports the bytes from then on. A kiosk that shows part of the farm reads its own printers only.',
        response: {
          200: Type.Array(
            Type.Object({
              printerId: Type.String(),
              sentBytes: Type.Number(),
              totalBytes: Type.Number(),
            }),
          ),
        },
      },
    },
    async (request) => {
      const shows = shownBy(request.principal);
      if (shows === null) return service.receiving();
      return service.receiving().filter(({ printerId }) => {
        const view = deps.farm.view(printerId);
        return view !== null && showsPrinter(shows, view);
      });
    },
  );
}
