import type { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  CAMERA_FEED_PATH,
  CameraFeedError,
  type CameraFeedService,
  type FarmRuntime,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import type { FeedLight } from '../camera-feeds.ts';
import { type CameraProxy, FRAME_BOUNDARY } from '../camera-proxy.ts';
import { fail } from '../errors.ts';
import { CameraUnreachable } from '../mjpeg.ts';
import { CameraName, ErrorBody } from '../schemas.ts';
import { NO_STORE, relayStream } from './cameras.ts';

const FeedStatus = Type.Union(
  [
    Type.Literal('off'),
    Type.Literal('not_mjpeg'),
    Type.Literal('waiting'),
    Type.Literal('on'),
    Type.Literal('removed_on_printer'),
    Type.Literal('camera_gone'),
    Type.Literal('removing'),
    Type.Literal('failed'),
  ],
  {
    description:
      '`off`: other apps cannot watch it; `not_mjpeg`: it cannot be relayed; `waiting`: the entry is written when the printer is back; `on`: the entry is on the printer; `removed_on_printer`: someone removed the entry on the printer; `camera_gone`: the printer no longer has the camera; `removing`: turned off, the entry is removed when the printer is back; `failed`: the last write to the printer failed.',
  },
);

const FeedRow = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  printerName: Type.String(),
  camera: Type.String(),
  status: FeedStatus,
  failure: Type.Union([Type.String(), Type.Null()], {
    description: 'Why the last write to the printer failed, for `failed`; null otherwise.',
  }),
});

const Leftover = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  printerName: Type.String(),
  uid: Type.String(),
  name: Type.String(),
});

const FeedList = Type.Object({
  rows: Type.Array(FeedRow),
  leftovers: Type.Array(Leftover, {
    description:
      'Farm entries on printers whose key this farm does not hold; their URLs do not work.',
  }),
  publicUrlSet: Type.Boolean({
    description: "Whether the farm's public address is set; without it no camera is turned on.",
  }),
});

const CameraParams = Type.Object({
  printerId: Type.String({ format: 'uuid' }),
  camera: CameraName,
});
const KeyParams = Type.Object({ key: Type.String({ pattern: '^[A-Za-z0-9_-]{43}$' }) });

const Picture = Type.Unsafe<Buffer>({ type: 'string', format: 'binary' });
const Frames = Type.Unsafe<Readable>({ type: 'string', format: 'binary' });

const STATUS: Record<CameraFeedError['code'], number> = {
  printer_not_found: 404,
  camera_not_found: 404,
  webcam_not_found: 404,
  not_mjpeg: 409,
  public_url_missing: 409,
  printer_offline: 409,
};

/**
 * Cameras that Fluidd, Mobileraker and other apps watch through the farm (cameras in other apps
 * spec): the list and its actions need `lights.manage`; the stream and the picture take the key in
 * the URL in place of a sign-in, and hold the camera's light while a viewer watches.
 */
export function cameraFeedRoutes(
  app: FastifyInstance,
  deps: {
    feeds: CameraFeedService;
    farm: Pick<FarmRuntime, 'view'>;
    proxy: CameraProxy;
    light: FeedLight;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['lights'];
  const manage = { permission: 'lights.manage' as const };

  function refused(reply: FastifyReply, error: unknown) {
    if (!(error instanceof CameraFeedError)) throw error;
    return reply.code(STATUS[error.code]).send(fail(error.code, error.message));
  }

  api.get(
    '/api/camera-feeds',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Every camera of every printer with how other apps may watch it through the farm, and the old farm entries on printers.',
        response: { 200: FeedList },
      },
    },
    async () => deps.feeds.list(),
  );

  api.put(
    '/api/camera-feeds/:printerId/:camera',
    {
      config: manage,
      schema: {
        tags,
        description:
          "Lets other apps watch the camera: the farm writes a webcam entry with a key into the printer's Moonraker, now or when the printer is back, and makes Fluidd show it in place of the camera.",
        params: CameraParams,
        response: { 200: FeedRow, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return await deps.feeds.turnOn(
          request.params.printerId,
          request.params.camera,
          request.principal?.userId ?? null,
        );
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  api.delete(
    '/api/camera-feeds/:printerId/:camera',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Stops other apps watching the camera: its key stops at once, and the entry goes from the printer now or when it is back.',
        params: CameraParams,
        response: { 204: Type.Null() },
      },
    },
    async (request, reply) => {
      await deps.feeds.turnOff(request.params.printerId, request.params.camera);
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/camera-feeds/turn-on-all',
    {
      config: manage,
      schema: {
        tags,
        description: 'Turns on every MJPEG camera of every printer that is off.',
        response: { 204: Type.Null(), 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.feeds.turnOnAll(request.principal?.userId ?? null);
      } catch (error) {
        return refused(reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  api.delete(
    '/api/printers/:printerId/farm-webcams/:uid',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Removes an old farm entry, one whose key this farm does not hold, from the printer. Any other entry is refused.',
        params: Type.Object({
          printerId: Type.String({ format: 'uuid' }),
          uid: Type.String({ minLength: 1, maxLength: 200 }),
        }),
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.feeds.removeLeftover(request.params.printerId, request.params.uid);
      } catch (error) {
        return refused(reply, error);
      }
      return reply.code(204).send(null);
    },
  );

  /** The camera a key opens, with the URL `pick` takes from it; null after answering 404. */
  async function byKey(
    reply: FastifyReply,
    key: string,
    pick: 'stream' | 'snapshot',
  ): Promise<{ printerId: string; camera: string; url: string } | null> {
    void reply.header('access-control-allow-origin', '*').header('cache-control', NO_STORE);
    const feed = await deps.feeds.byKey(key);
    const camera =
      feed === null
        ? undefined
        : deps.farm
            .view(feed.printerId)
            ?.cameras.find((one) => one.name === feed.camera && one.enabled);
    const url =
      camera === undefined || camera.streamFormat !== 'mjpeg'
        ? null
        : pick === 'stream'
          ? camera.streamUrl
          : camera.snapshotUrl;
    if (feed === null || url === null) {
      void reply.code(404).send(fail('camera_not_found', 'Camera not found'));
      return null;
    }
    return { ...feed, url };
  }

  api.get(
    `${CAMERA_FEED_PATH}:key/stream`,
    {
      config: { permission: null },
      schema: {
        tags,
        description: `A camera's MJPEG stream as \`multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}\`, for an app that cannot sign in: the key in the URL lets its holder watch this one camera and nothing else. The camera's lights stay on while the stream is open. Any site may read it.`,
        params: KeyParams,
        produces: [`multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}`],
        response: { 200: Frames, 404: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await byKey(reply, request.params.key, 'stream');
      if (found === null) return reply;
      return relayStream(request, reply, deps.proxy, found.url, () =>
        deps.light.hold(found.printerId, found.camera),
      );
    },
  );

  api.get(
    `${CAMERA_FEED_PATH}:key/snapshot`,
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          "One current picture of a camera, for an app that cannot sign in, taken with the camera's lights on. The key in the URL lets its holder see this one camera and nothing else. Any site may read it.",
        params: KeyParams,
        produces: ['image/*'],
        response: { 200: Picture, 404: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const found = await byKey(reply, request.params.key, 'snapshot');
      if (found === null) return reply;
      try {
        const picture = await deps.light.picture(found.printerId, found.camera, () =>
          deps.proxy.snapshot(found.url),
        );
        return reply.type(picture.type).send(picture.body);
      } catch (error) {
        if (!(error instanceof CameraUnreachable)) throw error;
        return reply.code(502).send(fail('camera_unreachable', error.message));
      }
    },
  );
}
