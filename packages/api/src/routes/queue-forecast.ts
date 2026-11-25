import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Queue, QueueRuleError } from '@plastic-barrel/core';
import type { QueueRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { Permission } from '../permissions.ts';
import type { QueueOutlook } from '../queue-outlook.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { may } from './queues.ts';

/** Rows to forecast: their plates and their targets in parts, as a row stores them. */
export const PreviewRows = Type.Array(
  Type.Object({
    plateIds: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 20 }),
    targets: Type.Record(
      Type.String({ format: 'uuid' }),
      Type.Integer({ minimum: 1, maximum: 1_000_000 }),
      { maxProperties: 50 },
    ),
  }),
  { maxItems: 20 },
);

/** A rough forecast of rows in a queue (scheduler rethink spec 9.3). */
export const ForecastSchema = Type.Object({
  plates: Type.Integer(),
  printS: Type.Number(),
  startsAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  endsAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
});

const ROWS: readonly Permission[] = ['queues.rows', 'prints.start'];

/**
 * The forecast of rows a person is about to add to a queue, without an order: the print dialog's
 * "Into a queue" asks it before the rows exist.
 */
export function queueForecastRoutes(
  app: FastifyInstance,
  deps: { queues: Pick<QueueRepository, 'get'>; outlook: Pick<QueueOutlook, 'preview'> },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.post(
    '/api/queues/:id/rows/preview',
    {
      config: { permission: ROWS },
      schema: {
        tags: ['queues'],
        description:
          'The rough forecast of adding rows to a queue: the plates and printer hours they take, and when they would start and end behind what the queue holds. Changes nothing.',
        params: IdParams,
        body: Type.Object({ rows: PreviewRows }),
        response: { 200: ForecastSchema, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      let queue: Queue;
      try {
        queue = await deps.queues.get(request.params.id);
      } catch (error) {
        if (error instanceof QueueRuleError) {
          return reply.code(404).send(fail('queue_not_found', 'No such queue'));
        }
        throw error;
      }
      if (!may(request, queue.owner, 'rows')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Missing permission for this queue'));
      }
      const forecast = await deps.outlook.preview(queue.id, request.body.rows);
      return {
        ...forecast,
        startsAt: forecast.startsAt?.toISOString() ?? null,
        endsAt: forecast.endsAt?.toISOString() ?? null,
      };
    },
  );
}
