import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import {
  type PrinterModelRepository,
  type SlicerEndpoint,
  SlicerEndpointExistsError,
  type SlicerEndpointRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';

const EndpointSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  printerProfileId: Type.String({ format: 'uuid' }),
  segment: Type.String(),
  address: Type.String({
    description:
      'The path a slicer is given, after this server’s address, such as `/slicer/Xy3…/`.',
  }),
  createdAt: Type.String({ format: 'date-time' }),
  replacedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  lastFileAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'When the last file came through it; null before the first.',
  }),
});

const WithKey = Type.Object({
  endpoint: EndpointSchema,
  key: Type.String({ description: 'The key, shown this once; the server keeps only its hash.' }),
});

export function endpointOut(endpoint: SlicerEndpoint) {
  return {
    id: endpoint.id,
    printerProfileId: endpoint.printerProfileId,
    segment: endpoint.segment,
    address: `/slicer/${endpoint.segment}/`,
    createdAt: endpoint.createdAt.toISOString(),
    replacedAt: endpoint.replacedAt?.toISOString() ?? null,
    lastFileAt: endpoint.lastFileAt?.toISOString() ?? null,
  };
}

/**
 * Creating, listing, replacing and deleting one's own slicer addresses (personal slicer addresses
 * design), for `files.upload`. Another person's address answers as one that does not exist.
 */
export function slicerEndpointRoutes(
  app: FastifyInstance,
  deps: { slicerEndpoints: SlicerEndpointRepository; models: PrinterModelRepository; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['slicer'];
  const config = { permission: 'files.upload' } as const;
  // The permission check has run, so a principal is there.
  const me = (request: FastifyRequest) => request.principal?.userId ?? '';
  const NotFound = fail('slicer_endpoint_not_found', 'No such slicer endpoint');

  api.get(
    '/api/slicer-endpoints',
    {
      config,
      schema: {
        tags,
        description: 'Your own slicer addresses, oldest first. A key is never listed.',
        response: { 200: Type.Array(EndpointSchema) },
      },
    },
    async (request) => (await deps.slicerEndpoints.list(me(request))).map(endpointOut),
  );

  api.post(
    '/api/slicer-endpoints',
    {
      config,
      schema: {
        tags,
        description:
          'Makes your own slicer address for a printer profile and answers it with its key, shown this once. Files sent through it are recorded as sent by you. 409 `slicer_endpoint_exists` when you have one for the profile; replace its key instead.',
        body: Type.Object({ printerProfileId: Type.String({ format: 'uuid' }) }),
        response: { 201: WithKey, 400: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const profiles = await deps.models.listProfiles();
      if (!profiles.some((profile) => profile.id === request.body.printerProfileId)) {
        return reply.code(400).send(fail('unknown_profile', 'No such printer profile'));
      }
      try {
        const { endpoint, key } = await deps.slicerEndpoints.create(
          request.body.printerProfileId,
          me(request),
        );
        return reply.code(201).send({ endpoint: endpointOut(endpoint), key });
      } catch (error) {
        if (!(error instanceof SlicerEndpointExistsError)) throw error;
        return reply.code(409).send(fail('slicer_endpoint_exists', error.message));
      }
    },
  );

  api.post(
    '/api/slicer-endpoints/:id/key',
    {
      config,
      schema: {
        tags,
        description:
          'Gives your address a new key, shown this once; the old key stops working at once. The address stays. 404 for an address that is not yours.',
        params: IdParams,
        response: { 200: WithKey, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const replaced = await deps.slicerEndpoints.replaceKey(
        request.params.id,
        me(request),
        deps.clock.now(),
      );
      if (replaced === null) return reply.code(404).send(NotFound);
      return { endpoint: endpointOut(replaced.endpoint), key: replaced.key };
    },
  );

  api.delete(
    '/api/slicer-endpoints/:id',
    {
      config,
      schema: {
        tags,
        description:
          'Deletes your address; slicers set up with it get 403 from then on. 404 for an address that is not yours.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.slicerEndpoints.delete(request.params.id, me(request))))
        return reply.code(404).send(NotFound);
      return reply.code(204).send(null);
    },
  );
}
