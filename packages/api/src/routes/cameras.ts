import type { Readable } from 'node:stream';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Camera, FarmRuntime } from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { type CameraProxy, FRAME_BOUNDARY } from '../camera-proxy.ts';
import { fail } from '../errors.ts';
import { CameraUnreachable } from '../mjpeg.ts';
import { CameraName, ErrorBody } from '../schemas.ts';

const CameraParams = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: CameraName,
});

const Picture = Type.Unsafe<Buffer>({ type: 'string', format: 'binary' });
const Frames = Type.Unsafe<Readable>({ type: 'string', format: 'binary' });

/** What the browser keeps of a camera picture: nothing, it changes every moment. */
export const NO_STORE = 'no-store';

/**
 * Relays a camera's MJPEG stream from `url` to the viewer through the proxy. `onWatching` runs once
 * the camera sent its first frame and the viewer is still there; what it returns runs when the
 * viewer leaves.
 */
export async function relayStream(
  request: FastifyRequest,
  reply: FastifyReply,
  proxy: CameraProxy,
  url: string,
  onWatching?: () => Promise<() => void>,
): Promise<FastifyReply> {
  // A viewer may leave while the camera's first frame is still on its way; `close` does not
  // fire again for a listener added after that, so it is listened to before the wait.
  let left = false;
  let stop = () => {
    left = true;
  };
  request.raw.on('close', () => stop());
  let viewer: Awaited<ReturnType<CameraProxy['watch']>>;
  try {
    viewer = await proxy.watch(url);
  } catch (error) {
    if (!(error instanceof CameraUnreachable)) throw error;
    return reply.code(502).send(fail('camera_unreachable', error.message));
  }
  if (left) {
    viewer.stop();
    return reply;
  }
  let done = () => {};
  stop = () => {
    viewer.stop();
    done();
  };
  if (onWatching !== undefined) {
    const release = await onWatching();
    if (left) release();
    else done = release;
  }
  return reply
    .header('cache-control', NO_STORE)
    .header('x-accel-buffering', 'no')
    .type(`multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}`)
    .send(viewer.stream);
}

/**
 * The camera proxy (spec 4.9.6): one current picture and the MJPEG stream of a printer's camera,
 * fetched by the server from the URLs the printer lists, so a browser that cannot reach the printer
 * still sees it. Both need `printers.view`.
 */
export function cameraRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    proxy: CameraProxy;
    /** Ends the stream of someone who lost access while they watch; a test may leave it out. */
    accountChanges?: AccountChanges;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];

  /** The enabled camera, or the answer that says why there is none. */
  function find(
    reply: FastifyReply,
    params: { id: string; name: string },
    url: (camera: Camera) => string | null,
  ): string | null {
    const printer = deps.farm.view(params.id);
    if (printer === null) {
      void reply.code(404).send(fail('printer_not_found', 'Printer not found'));
      return null;
    }
    const camera = printer.cameras.find((one) => one.name === params.name && one.enabled);
    const found = camera === undefined ? null : url(camera);
    if (found === null) {
      void reply.code(404).send(fail('camera_not_found', 'Camera not found'));
    }
    return found;
  }

  /** Ends the stream once its viewer may no longer see printers; returns what stops the watch. */
  function endWithoutAccess(request: FastifyRequest, reply: FastifyReply): () => void {
    const { accountChanges } = deps;
    if (accountChanges === undefined) return () => {};
    const check = () => {
      app
        .authenticate(request)
        .then((principal) => {
          if (!principal?.permissions.has('printers.view')) reply.raw.destroy();
        })
        .catch((error: unknown) =>
          request.log.warn({ err: error }, 'Could not re-check camera stream access'),
        );
    };
    const stop = accountChanges.onChange(check);
    // The camera's first frame may take seconds, and access may have gone meanwhile.
    check();
    return stop;
  }

  function unreachable(reply: FastifyReply, error: unknown) {
    if (!(error instanceof CameraUnreachable)) throw error;
    return reply.code(502).send(fail('camera_unreachable', error.message));
  }

  api.get(
    '/api/printers/:id/cameras/:name/snapshot',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'One current picture of the camera, fetched by the server from the snapshot URL the ' +
          'printer lists (spec 4.9.6). A picture is kept for a second. `502` when the camera does ' +
          'not answer a picture within five seconds.',
        params: CameraParams,
        produces: ['image/*'],
        response: { 200: Picture, 404: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const url = find(reply, request.params, (camera) => camera.snapshotUrl);
      if (url === null) return reply;
      try {
        const picture = await deps.proxy.snapshot(url);
        return reply.header('cache-control', NO_STORE).type(picture.type).send(picture.body);
      } catch (error) {
        return unreachable(reply, error);
      }
    },
  );

  api.get(
    '/api/printers/:id/cameras/:name/stream',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          `The camera's MJPEG stream as \`multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}\`, ` +
          'relayed by the server from the stream URL the printer lists (spec 4.9.6). Every viewer ' +
          'shares one connection to the camera; the answer starts with the latest frame and lasts ' +
          'until the viewer leaves or the camera stops. `502` when the camera sends no frame ' +
          'within five seconds.',
        params: CameraParams,
        produces: [`multipart/x-mixed-replace; boundary=${FRAME_BOUNDARY}`],
        response: { 200: Frames, 404: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const url = find(reply, request.params, (camera) =>
        camera.streamFormat === 'mjpeg' ? camera.streamUrl : null,
      );
      if (url === null) return reply;
      return relayStream(request, reply, deps.proxy, url, async () =>
        endWithoutAccess(request, reply),
      );
    },
  );
}
