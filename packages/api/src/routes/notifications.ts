import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type { NotificationRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { IdList, Notification } from '../schemas.ts';

const config = { permission: 'notifications.view' as const };

export function notificationRoutes(
  app: FastifyInstance,
  deps: { notifications: NotificationRepository; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/notifications',
    {
      config,
      schema: {
        tags: ['notifications'],
        querystring: Type.Object({
          unread: Type.Optional(Type.Boolean()),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
        }),
        response: { 200: Type.Array(Notification) },
      },
    },
    async (request) =>
      deps.notifications.list({
        limit: request.query.limit ?? 50,
        unreadOnly: request.query.unread ?? false,
      }),
  );

  api.post(
    '/api/notifications/read',
    {
      config,
      schema: {
        tags: ['notifications'],
        body: Type.Object({ ids: IdList }),
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.notifications.markRead(request.body.ids, deps.clock.now());
      return reply.code(204).send(null);
    },
  );
}
