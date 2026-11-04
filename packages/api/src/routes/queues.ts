import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { OrderRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';

/** The queues orders go in (plan R16). M2a reads them; creating and serving queues is M2c's. */
export function queueRoutes(app: FastifyInstance, deps: { orders: OrderRepository }): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get(
    '/api/queues',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['orders'],
        description: 'Every queue, the highest priority first. M2a has the one queue "Main".',
        response: {
          200: Type.Array(
            Type.Object({
              id: Type.String({ format: 'uuid' }),
              name: Type.String(),
              priority: Type.Integer({ description: '1 is the highest.' }),
            }),
          ),
        },
      },
    },
    async () => deps.orders.queues(),
  );
}
