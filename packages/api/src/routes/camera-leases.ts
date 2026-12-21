import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { CameraLeaseError, type LeaseHolder, type LightService } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';

const LeaseParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const LeaseSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ttlS: Type.Integer({
    description:
      'Seconds the lease lives without a renewal (45); renew it every 15 seconds while the camera is in view.',
  }),
  idleLimitS: Type.Union([Type.Integer(), Type.Null()], {
    description:
      'Seconds without use of the device after which the client lets go and the server ends the lease; null for never.',
  }),
  active: Type.Boolean({
    description:
      'Whether looking switches anything: false when the auto light is off for this person, nothing lights the camera, or a light is in a manual mode.',
  }),
});

/** Who holds a lease: the signed-in session, or the token, of the request. */
export function leaseHolder(principal: Principal): LeaseHolder {
  if (principal.via === 'token') {
    return { kind: 'token', tokenId: `${principal.userId}:${principal.tokenName ?? ''}` };
  }
  return {
    kind: 'user',
    userId: principal.userId,
    ...(principal.sessionHash === null ? {} : { session: principal.sessionHash }),
  };
}

function refused(error: CameraLeaseError) {
  switch (error.code) {
    case 'printer_not_found':
      return fail('printer_not_found', error.message);
    case 'camera_not_found':
      return fail('camera_not_found', error.message);
    case 'lease_not_found':
      return fail('lease_not_found', error.message);
  }
}

/**
 * Leases on the light of a camera (camera light spec, section 4): a client takes one while a camera
 * is in view, renews it, and gives it back. A lease belongs to the session or token that took it.
 * All need `lights.use` and, for the printer, `printers.view`. A kiosk screen needs `printers.view`
 * alone, and only for the printers it shows (spec 4.16.2); its lease never ends for idleness, since
 * nobody uses a kiosk by hand while it shows a camera.
 */
export function cameraLeaseRoutes(app: FastifyInstance, deps: { lights: LightService }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['lights'];
  const canView = (principal: Principal) => principal.permissions.has('printers.view');
  /** People take a lease with `lights.use`; a kiosk screen with what lets it see the printer. */
  const access = {
    permission: 'lights.use',
    kiosk: true,
    kioskPermission: 'printers.view',
  } as const;

  api.post(
    '/api/camera-leases',
    {
      config: access,
      schema: {
        tags,
        description:
          'Starts looking at a camera: in auto mode its lights come on while at least one lease lives. A kiosk screen needs `printers.view` in place of `lights.use`; its lease has no idle limit, and a kiosk that shows part of the farm gets 404 `printer_not_found` for any other printer.',
        body: Type.Object({
          printerId: Type.String({ format: 'uuid' }),
          camera: Type.String({ minLength: 1, maxLength: 200 }),
        }),
        response: { 201: LeaseSchema, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal as Principal;
      if (!canView(principal)) {
        return reply.code(403).send(fail('missing_permission', 'Missing permission printers.view'));
      }
      try {
        const lease = await deps.lights.openLease({
          holder: leaseHolder(principal),
          printerId: request.body.printerId,
          camera: request.body.camera,
          userId: principal.userId,
          unattended: principal.kiosk !== null,
        });
        return reply.code(201).send(lease);
      } catch (error) {
        if (error instanceof CameraLeaseError) return reply.code(404).send(refused(error));
        throw error;
      }
    },
  );

  api.put(
    '/api/camera-leases/:id',
    {
      config: access,
      schema: {
        tags,
        description:
          'Keeps a lease alive with how long the device has not been used. At or past the idle limit the lease ends (`alive: false`); a lease that ended answers 404.',
        params: LeaseParams,
        body: Type.Object({
          idleS: Type.Integer({
            minimum: 0,
            maximum: 31_536_000,
            description:
              'Seconds since the person last used the device (pointer, touch, key, scroll).',
          }),
        }),
        response: {
          200: Type.Object({ alive: Type.Boolean(), active: Type.Boolean() }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      try {
        return await deps.lights.renewLease(
          request.params.id,
          leaseHolder(request.principal as Principal),
          request.body.idleS,
        );
      } catch (error) {
        if (error instanceof CameraLeaseError) return reply.code(404).send(refused(error));
        throw error;
      }
    },
  );

  api.delete(
    '/api/camera-leases/:id',
    {
      config: access,
      schema: {
        tags,
        description: 'Stops looking. The light goes off after the off grace when no lease is left.',
        params: LeaseParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        deps.lights.releaseLease(request.params.id, leaseHolder(request.principal as Principal));
      } catch (error) {
        if (error instanceof CameraLeaseError) return reply.code(404).send(refused(error));
        throw error;
      }
      return reply.code(204).send(null);
    },
  );
}
