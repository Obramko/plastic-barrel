import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime } from '@plastic-barrel/core';
import { type PlaceRepository, PlaceRuleError } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams, MAX_PLACE_SIZE, Place, PlaceKind } from '../schemas.ts';

const NotFound = fail('place_not_found', 'No such place');

/** An occupied cell is a conflict with another printer; every other placement problem is the request's. */
export function placeRuleStatus(error: PlaceRuleError): 400 | 409 {
  return error.code === 'occupied' ? 409 : 400;
}

const Size = Type.Integer({ minimum: 1, maximum: MAX_PLACE_SIZE });
const Sort = Type.Integer({
  minimum: -1_000_000,
  maximum: 1_000_000,
  description: 'Order in lists; lower comes first. A new place goes last when it is left out.',
});

/** Named spots where printers stand: racks, tables, the floor (spec 3.1a, ADR 0011). */
export function placeRoutes(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; places: PlaceRepository },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['places'];

  api.get(
    '/api/places',
    {
      config: { permission: 'printers.view' },
      schema: { tags, response: { 200: Type.Array(Place) } },
    },
    async () => deps.places.list(),
  );

  api.post(
    '/api/places',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        body: Type.Object({
          name: DisplayName,
          kind: PlaceKind,
          rows: Size,
          columns: Size,
          sort: Type.Optional(Sort),
        }),
        response: { 201: Place, 400: ErrorBody },
      },
    },
    async (request, reply) => reply.code(201).send(await deps.places.create(request.body)),
  );

  api.patch(
    '/api/places/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Changes a place. Making it smaller than the cells its printers stand in is refused; ' +
          'move those printers first.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          kind: Type.Optional(PlaceKind),
          rows: Type.Optional(Size),
          columns: Type.Optional(Size),
          sort: Type.Optional(Sort),
        }),
        response: { 200: Place, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const place = await deps.places.update(request.params.id, request.body);
        if (place === null) return reply.code(404).send(NotFound);
        await deps.farm.refreshPlaces();
        return place;
      } catch (error) {
        // A rule refuses only a resize that would leave a printer outside the place.
        if (error instanceof PlaceRuleError) {
          return reply.code(400).send(fail(error.code, error.message));
        }
        throw error;
      }
    },
  );

  api.delete(
    '/api/places/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Deletes a place. Its printers stay and have no place until they are moved.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.places.delete(request.params.id))) return reply.code(404).send(NotFound);
      await deps.farm.refreshPlaces();
      return reply.code(204).send(null);
    },
  );
}
