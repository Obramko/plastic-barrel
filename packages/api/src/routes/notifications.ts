import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  CHAT_KINDS,
  CHAT_SHELVES,
  CLOSE_REASONS,
  type Clock,
  type CloseReason,
  DELIVERIES,
  GROUP_SHELVES,
  NOTIFY_CHANNELS,
  PERSON_SHELVES,
} from '@plastic-barrel/core';
import type { NotificationRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { routesNotifications } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import type { NotificationChanges } from '../notification-changes.ts';
import { ErrorBody, IdList, Notification } from '../schemas.ts';
import { notifiedCause } from '../stop-explanations.ts';

const config = { permission: 'notifications.view' as const };
const tags = ['notifications'];

/** The stored reason as the core's list names it; a value outside the list reads as unknown. */
function closeReason(stored: string | null): CloseReason | null {
  return CLOSE_REASONS.find((reason) => reason === stored) ?? null;
}

export function notificationRoutes(
  app: FastifyInstance,
  deps: {
    notifications: NotificationRepository;
    notificationChanges: NotificationChanges;
    clock: Clock;
    /** Hears what a person read, and in which session, so it can leave their other devices. */
    onRead?: (userId: string, ids: string[], sessionId: string | null) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/notifications',
    {
      config: { ...config, kiosk: true },
      schema: {
        tags,
        description:
          'Notifications, newest first, with read state as the caller sees it: everyone reads for ' +
          'themselves, and an API token reads its owner’s state. Those meant for named people ' +
          'are listed to them only, except to an extension’s token with `channels.link`, which ' +
          'lists them all to route them, as its event stream does. To fetch everything, pass the id ' +
          'of the last notification of a page as `before` until a page comes back shorter than ' +
          '`limit`.',
        querystring: Type.Object({
          unread: Type.Optional(
            Type.Boolean({ description: 'Only those the caller has not read.' }),
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 50 })),
          before: Type.Optional(
            Type.String({
              format: 'uuid',
              description: 'Only those listed after this notification: the next page.',
            }),
          ),
          printerId: Type.Optional(
            Type.String({ format: 'uuid', description: 'Only those about this printer.' }),
          ),
        }),
        response: { 200: Type.Array(Notification) },
      },
    },
    async (request) => {
      const records = await deps.notifications.list({
        userId: request.principal?.userId ?? '',
        everyone: request.principal != null && routesNotifications(request.principal),
        limit: request.query.limit ?? 50,
        unreadOnly: request.query.unread ?? false,
        before: request.query.before,
        printerId: request.query.printerId,
      });
      return records.map((record) => ({
        ...record,
        closedReason: closeReason(record.closedReason),
        stopCause: notifiedCause(record),
      }));
    },
  );

  const Shelf = Type.Union([
    Type.Literal('now'),
    Type.Literal('visit'),
    Type.Literal('dispatcher'),
  ]);
  const Delivery = Type.Union([Type.Literal('ring'), Type.Literal('silent'), Type.Literal('off')]);
  const Defaults = Type.Object({ now: Delivery, visit: Delivery, dispatcher: Delivery });
  api.get(
    '/api/notification-routing',
    {
      config,
      schema: {
        tags,
        description:
          'What notification routing is made of (release spec 5.2): the channels a person can get notifications in, the messengers and `push`, the shelves a chat can get, the deliveries of a cell, the kinds that may be set apart from their shelf with the shelf each lands on, and what a person and a group get when nobody set anything. The farm and person values live in the settings (`notifyNowTelegram` and the like, `notifyKinds`), a group chat’s in its settings (`shelves`, `kinds`).',
        response: {
          200: Type.Object({
            channels: Type.Array(Type.String()),
            shelves: Type.Array(Shelf),
            deliveries: Type.Array(Delivery),
            kinds: Type.Array(Type.Object({ kind: Type.String(), shelf: Shelf })),
            personDefaults: Defaults,
            groupDefaults: Defaults,
          }),
        },
      },
    },
    async () => ({
      channels: [...NOTIFY_CHANNELS],
      shelves: [...CHAT_SHELVES],
      deliveries: [...DELIVERIES],
      kinds: CHAT_KINDS.map(({ kind, shelf }) => ({ kind, shelf })),
      personDefaults: { ...PERSON_SHELVES },
      groupDefaults: { ...GROUP_SHELVES },
    }),
  );

  api.get(
    '/api/notifications/unread-count',
    {
      config: { ...config, kiosk: true },
      schema: {
        tags,
        description: 'How many notifications the caller has not read (a token: its owner).',
        response: { 200: Type.Object({ count: Type.Integer({ minimum: 0 }) }) },
      },
    },
    async (request) => ({
      count: await deps.notifications.countUnread(request.principal?.userId ?? ''),
    }),
  );

  api.post(
    '/api/notifications/read',
    {
      config: { ...config, kiosk: true },
      schema: {
        tags,
        description:
          'Marks notifications read for the caller only; they stay new for everyone else. Refused ' +
          'for an API token: what its owner has seen changes from a signed-in session only.',
        body: Type.Object({ ids: IdList }),
        response: { 204: Type.Null(), 403: ErrorBody },
      },
    },
    async (request, reply) => {
      // A narrow token (only notifications.view) must not be able to hide new notifications from
      // the person it belongs to.
      if (request.principal?.via !== 'session') {
        return reply
          .code(403)
          .send(fail('session_required', 'Mark notifications read from a signed-in session'));
      }
      const userId = request.principal.userId;
      await deps.notifications.markRead(userId, request.body.ids, deps.clock.now());
      deps.notificationChanges.emit({ userId });
      deps.onRead?.(userId, request.body.ids, request.principal.sessionHash);
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/notifications',
    {
      config: { permission: 'notifications.manage' },
      schema: {
        tags,
        description:
          'Deletes every notification for everyone, with everyone’s read state. Every event ' +
          'stream with `notifications.view` hears `notifications_changed`.',
        response: { 204: Type.Null() },
      },
    },
    async (_request, reply) => {
      await deps.notifications.deleteAll();
      deps.notificationChanges.emit({ userId: null });
      return reply.code(204).send(null);
    },
  );
}
