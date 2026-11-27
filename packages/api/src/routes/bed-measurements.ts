import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { BedMeasurement, Clock } from '@plastic-barrel/core';
import type { BedMeasurementRepository, PrinterRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { BedMeasurementRefused, type BedMeasureRuns } from '../bed-measure.ts';
import { ErrorCodeSchema, fail } from '../errors.ts';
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
    bedMeasure: BedMeasureRuns;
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

  api.post(
    '/api/printers/:id/bed-measurements',
    {
      config: { permission: 'printers.measure' },
      schema: {
        tags: ['printers'],
        description:
          'Starts a controlled bed measurement on a printer (bed level 5.9): it homes, heats the ' +
          'bed, soaks, probes into the farm profile, puts the earlier mesh back and switches off. ' +
          'Answers 202 once it is under way; `bedLevel.running` on the printer shows where it ' +
          'stands. Refused with 409 `bed_measurement_refused` and a `reason` before anything is ' +
          'sent: `unavailable` (check off, no probe or no `bed_mesh`), `not_ready` (offline, ' +
          'Klipper not ready, not idle), `awaiting_clear`, `busy` (a start or an action holds the ' +
          'printer), `running`, `out_of_service_unconfirmed` (send `confirmOutOfService: true` ' +
          'after the person confirmed: the hotend or the bed may be out), or ' +
          '`print_block_unconfirmed` with the `blocks` that forbid measurements now (send their ids ' +
          'in `confirmBlockIds` after the person confirmed).',
        params: IdParams,
        body: Type.Object({
          confirmOutOfService: Type.Optional(
            Type.Boolean({
              description: 'The person confirmed measuring a printer that is out of service.',
            }),
          ),
          confirmBlockIds: Type.Optional(
            Type.Array(Type.String({ format: 'uuid' }), {
              maxItems: 50,
              description:
                'The print blocks the person confirmed measuring under; every block that forbids ' +
                'measurements on the printer now must be named.',
            }),
          ),
        }),
        response: {
          202: Type.Null(),
          404: ErrorBody,
          409: Type.Object({
            error: Type.String(),
            code: ErrorCodeSchema,
            reason: Type.Optional(
              Type.Union(
                [
                  Type.Literal('unavailable'),
                  Type.Literal('not_ready'),
                  Type.Literal('awaiting_clear'),
                  Type.Literal('busy'),
                  Type.Literal('running'),
                  Type.Literal('out_of_service_unconfirmed'),
                  Type.Literal('print_block_unconfirmed'),
                ],
                { description: 'Why, with `bed_measurement_refused`.' },
              ),
            ),
            blocks: Type.Optional(
              Type.Array(
                Type.Object({
                  id: Type.String(),
                  note: Type.String(),
                  endsAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
                }),
                { description: 'With `print_block_unconfirmed`: the blocks to confirm.' },
              ),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      try {
        await deps.bedMeasure.start(request.params.id, {
          confirmOutOfService: request.body.confirmOutOfService ?? false,
          confirmBlockIds: request.body.confirmBlockIds ?? [],
        });
      } catch (error) {
        if (!(error instanceof BedMeasurementRefused)) throw error;
        if (error.reason === 'printer_not_found') return reply.code(404).send(NotFound);
        if (error.reason === 'print_writes_off') {
          return reply
            .code(409)
            .send(fail('print_writes_off', 'This server may not write to this printer'));
        }
        return reply.code(409).send({
          ...fail('bed_measurement_refused', `The bed measurement was refused: ${error.reason}`),
          reason: error.reason,
          ...(error.blocks.length === 0
            ? {}
            : {
                blocks: error.blocks.map((block) => ({
                  ...block,
                  endsAt: block.endsAt?.toISOString() ?? null,
                })),
              }),
        });
      }
      return reply.code(202).send(null);
    },
  );

  api.delete(
    '/api/printers/:id/bed-measurements/current',
    {
      config: { permission: 'printers.measure' },
      schema: {
        tags: ['printers'],
        description:
          "Stops the printer's manual bed measurement once the command under way returns; it is " +
          'recorded as interrupted and the heaters go off. 204 also when none runs.',
        params: IdParams,
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      deps.bedMeasure.cancel(request.params.id);
      return reply.code(204).send(null);
    },
  );
}
