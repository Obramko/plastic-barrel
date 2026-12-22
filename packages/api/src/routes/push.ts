import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type {
  ChannelMessageRepository,
  PushDevice,
  PushDeviceRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import type { PushKeys } from '../push/keys.ts';
import { PUSH_CHANNEL, type PushNotifier } from '../push/push-notifier.ts';
import { isPushService } from '../push/services.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

const Endpoint = Type.String({
  maxLength: 2000,
  description: 'The browser’s address at its push service (`PushSubscription.endpoint`).',
});
const Key = (description: string) =>
  Type.String({ pattern: '^[A-Za-z0-9_-]+=*$', maxLength: 200, description });

const Subscription = {
  endpoint: Endpoint,
  p256dh: Key('The browser’s public key, URL-safe base64.'),
  auth: Key('The browser’s authentication secret, URL-safe base64.'),
  name: Type.String({
    minLength: 1,
    maxLength: 80,
    description: 'What the list of devices says, such as "Chrome on Android".',
  }),
};

const Device = Type.Object({
  id: Type.String(),
  name: Type.String(),
  createdAt: DateTime,
  lastSentAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the push service last took a message for it; null before the first one.',
  }),
  current: Type.Boolean({ description: 'Whether it is the browser that asks.' }),
});

const SESSION_ONLY = fail('session_required', 'Manage push from a signed-in session');
const NOT_FOUND = fail('push_device_not_found', 'You have no such device');
const BAD_SERVICE = fail('unknown_push_service', 'The farm does not send to this push service');
const NOT_DELIVERED = fail(
  'push_not_delivered',
  'The push service did not take the first message, so push stays off on this device',
);

/**
 * Push on a person's own devices (Web Push spec 2): the devices, turning push on in this browser and
 * off anywhere, and what left a device's screen. All of it from a signed-in session, never a kiosk
 * or an API token: a device belongs to the session of its browser.
 */
export function pushRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    pushDevices: PushDeviceRepository;
    channelRecord: Pick<ChannelMessageRepository, 'markRemoved'>;
    pushKeys: PushKeys;
    push: PushNotifier;
    settings: Pick<SettingsService, 'farm'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['notifications'];
  const config = { permission: 'notifications.view' as const };

  function session(request: FastifyRequest): { userId: string; sessionId: string } | null {
    const { principal } = request;
    if (principal?.via !== 'session' || principal.sessionHash === null) return null;
    return { userId: principal.userId, sessionId: principal.sessionHash };
  }

  function shown(device: PushDevice, sessionId: string): Static<typeof Device> {
    return {
      id: device.id,
      name: device.name,
      createdAt: device.createdAt as never,
      lastSentAt: device.lastSentAt as never,
      current: device.sessionId === sessionId,
    };
  }

  api.get(
    '/api/push',
    {
      config,
      schema: {
        tags,
        description:
          'What a browser needs to turn push on, and the devices you turned it on in. The farm makes its key pair on the first call.',
        response: {
          200: Type.Object({
            publicKey: Type.String({
              description:
                'The farm’s public key (VAPID), for `applicationServerKey` of `pushManager.subscribe`.',
            }),
            httpsUrl: Type.Union([Type.String(), Type.Null()], {
              description:
                'The farm’s public address when it is an HTTPS one: browsers allow push there only.',
            }),
            devices: Type.Array(Device),
          }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const mine = session(request);
      if (mine === null) return reply.code(403).send(SESSION_ONLY);
      const publicUrl = (await deps.settings.farm()).publicUrl ?? '';
      const devices = await deps.pushDevices.ofUser(mine.userId);
      return {
        publicKey: (await deps.pushKeys.pair()).publicKey,
        httpsUrl: publicUrl.startsWith('https://') ? publicUrl : null,
        devices: devices.map((device) => shown(device, mine.sessionId)),
      };
    },
  );

  api.post(
    '/api/push/devices',
    {
      config,
      schema: {
        tags,
        description:
          'Turns push on in the browser that asks and sends it a first message. When the push service does not take that message, the device is not kept.',
        body: Type.Object(Subscription),
        response: { 201: Device, 400: ErrorBody, 403: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const mine = session(request);
      if (mine === null) return reply.code(403).send(SESSION_ONLY);
      if (!isPushService(request.body.endpoint)) return reply.code(400).send(BAD_SERVICE);
      const device = await deps.pushDevices.add({
        ...request.body,
        ...mine,
        createdAt: deps.clock.now(),
      });
      if ((await deps.push.greet(device)) !== 'sent') {
        await deps.pushDevices.remove(device.id);
        return reply.code(502).send(NOT_DELIVERED);
      }
      return reply
        .code(201)
        .send(shown({ ...device, lastSentAt: deps.clock.now() }, mine.sessionId));
    },
  );

  api.put(
    '/api/push/devices/current',
    {
      config,
      schema: {
        tags,
        description:
          'Tells the farm what the subscription of the browser that asks is now: after a new sign-in, or when the browser changed its address. 404 when you have no device at the address known before; the browser then drops its subscription.',
        body: Type.Object({
          ...Subscription,
          name: Type.Optional(Subscription.name),
          knownAs: Type.Optional({
            ...Endpoint,
            description: 'The address the farm knows, when the browser has a new one.',
          }),
        }),
        response: { 200: Device, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const mine = session(request);
      if (mine === null) return reply.code(403).send(SESSION_ONLY);
      const { knownAs, ...now } = request.body;
      if (!isPushService(now.endpoint)) return reply.code(400).send(BAD_SERVICE);
      const device = await deps.pushDevices.refresh(mine.userId, knownAs ?? now.endpoint, {
        ...now,
        sessionId: mine.sessionId,
      });
      if (device === null) return reply.code(404).send(NOT_FOUND);
      return shown(device, mine.sessionId);
    },
  );

  api.delete(
    '/api/push/devices/:id',
    {
      config,
      schema: {
        tags,
        description: 'Turns push off on one of your devices.',
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const mine = session(request);
      if (mine === null) return reply.code(403).send(SESSION_ONLY);
      if (!(await deps.pushDevices.remove(request.params.id, mine.userId))) {
        return reply.code(404).send(NOT_FOUND);
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/push/dismissed',
    {
      config,
      schema: {
        tags,
        description:
          'Says which notifications left the screen of the browser that asks, swiped away or tapped, so the farm sends no closing for them. They stay unread.',
        body: Type.Object({
          tags: Type.Array(Type.String({ maxLength: 64 }), { maxItems: 100 }),
        }),
        response: { 204: Type.Null(), 403: ErrorBody },
      },
    },
    async (request, reply) => {
      const mine = session(request);
      if (mine === null) return reply.code(403).send(SESSION_ONLY);
      const device = await deps.pushDevices.ofSession(mine.sessionId);
      if (device !== null) {
        await deps.channelRecord.markRemoved(
          PUSH_CHANNEL,
          device.id,
          request.body.tags,
          deps.clock.now(),
        );
      }
      return reply.code(204).send(null);
    },
  );
}
