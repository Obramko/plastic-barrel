import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { BedMeasurement, Clock } from '@plastic-barrel/core';
import type { BedMeasurementRepository, PrinterRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { BedMeasurementSummary, ErrorBody, IdParams, LatestBedMeshes } from '../schemas.ts';

const NotFound = fail('printer_not_found', 'No such printer');

const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_HISTORY_DAYS = 365;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5000;

/** A measurement with points as the API gives it; null when it has none. */
function meshOf(measurement: BedMeasurement | null) {
  if (measurement === null || measurement.matrix === null) return null;
  const { printerId: _printer, matrix, min, max, ...summary } = measurement;
  return { ...summary, points: matrix, areaMin: min, areaMax: max };
}

export function bedMeasurementRoutes(
  app: FastifyInstance,
  deps: {
    printers: PrinterRepository;
    bedMeasurements: BedMeasurementRepository;
    clock: Clock;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/printers/:id/bed-measurements',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          "A printer's bed measurements, newest first, without their probed points: what a " +
          'chart of the bed level over time needs. `since` (inclusive) defaults to a year ago ' +
          'and `before` (exclusive) to no end; to page back, pass the `startedAt` of the last ' +
          'item as `before`. An archived printer keeps its measurements and answers too.',
        params: IdParams,
        querystring: Type.Object({
          since: Type.Optional(
            Type.String({
              format: 'date-time',
              description: 'Only measurements that started at or after this time.',
            }),
          ),
          before: Type.Optional(
            Type.String({
              format: 'date-time',
              description: 'Only measurements that started before this time.',
            }),
          ),
          kind: Type.Optional(Type.Union([Type.Literal('quick'), Type.Literal('controlled')])),
          limit: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT }),
          ),
        }),
        response: {
          200: Type.Object({ items: Type.Array(BedMeasurementSummary) }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if ((await deps.printers.status(printerId)) === null) return reply.code(404).send(NotFound);
      const { since, before, kind, limit } = request.query;
      const items = await deps.bedMeasurements.list(printerId, {
        since:
          since === undefined
            ? new Date(deps.clock.now().getTime() - DEFAULT_HISTORY_DAYS * DAY_MS)
            : new Date(since),
        before: before === undefined ? undefined : new Date(before),
        kind,
        limit: limit ?? DEFAULT_LIMIT,
      });
      return { items: items.map(({ printerId: _printer, ...item }) => item) };
    },
  );

  api.get(
    '/api/printers/:id/bed-measurements/latest',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          "A printer's newest finished bed mesh of each kind, with its probed points: what a " +
          'picture of the bed needs. A measurement that failed or was interrupted has no mesh and ' +
          'never stands in for the last one. Null for a kind the printer has no mesh of.',
        params: IdParams,
        response: {
          200: LatestBedMeshes,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printerId = request.params.id;
      if ((await deps.printers.status(printerId)) === null) return reply.code(404).send(NotFound);
      const meshes = await deps.bedMeasurements.latestMeshes(printerId);
      return { controlled: meshOf(meshes.controlled), quick: meshOf(meshes.quick) };
    },
  );
}
