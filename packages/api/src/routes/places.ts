import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock, FarmRuntime } from '@plastic-barrel/core';
import { type PlaceRepository, PlaceRuleError, PowerSourceRuleError } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { shownBy, showsPlace } from '../kiosk-shows.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { DisplayName, ErrorBody, IdParams, MAX_PLACE_SIZE, Place, PlaceKind } from '../schemas.ts';
import { powerSourceRuleBody } from './power-sources.ts';

const NotFound = fail('place_not_found', 'No such place');

/**
 * An occupied cell is a conflict with another printer and a place with an open print block cannot be
 * deleted; every other placement problem is the request's.
 */
export function placeRuleStatus(error: PlaceRuleError): 400 | 409 {
  return error.code === 'occupied' || error.code === 'has_blocks' ? 409 : 400;
}

/** The API code of a placement rule; `has_blocks` is the only one named for what it refuses. */
export function placeRuleCode(error: PlaceRuleError): ErrorCode {
  return error.code === 'has_blocks' ? 'place_has_blocks' : error.code;
}

const Size = Type.Integer({ minimum: 1, maximum: MAX_PLACE_SIZE });
const Sort = Type.Integer({
  minimum: -1_000_000,
  maximum: 1_000_000,
  description: 'Order in lists; lower comes first. A new place goes last when it is left out.',
});

const LocationId = Type.String({
  format: 'uuid',
  description:
    'The location the place is at; a new place goes to the default location when it is left out.',
});

const PowerSourceId = Type.Union([Type.Null(), Type.String({ format: 'uuid' })], {
  description:
    'A power source of the place’s location for its printers that have none of their own ' +
    '(400 `power_source_other_location` for another location’s); `null` follows the location.',
});

/** Named spots where printers stand: racks, tables, the floor (spec 3.1a, ADR 0011). */
export function placeRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    farm: FarmRuntime;
    places: PlaceRepository;
    blocks: Pick<PrintBlocks, 'featureOn' | 'load'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['places'];

  api.get(
    '/api/places',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: { tags, response: { 200: Type.Array(Place) } },
    },
    async (request) => {
      const shows = shownBy(request.principal);
      const views = deps.farm.views();
      return (await deps.places.list()).filter((place) => showsPlace(shows, place, views));
    },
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
          locationId: Type.Optional(LocationId),
          powerSourceId: Type.Optional(PowerSourceId),
        }),
        response: { 201: Place, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return reply.code(201).send(await deps.places.create(request.body));
      } catch (error) {
        // A rule refuses only a location that does not exist.
        if (error instanceof PlaceRuleError) {
          return reply.code(400).send(fail(placeRuleCode(error), error.message));
        }
        if (error instanceof PowerSourceRuleError) {
          return reply.code(400).send(powerSourceRuleBody(error));
        }
        throw error;
      }
    },
  );

  api.patch(
    '/api/places/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Changes a place. Making it smaller than the cells its printers stand in is refused; ' +
          'move those printers first. Moving it to another location moves its printers with it.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          kind: Type.Optional(PlaceKind),
          rows: Type.Optional(Size),
          columns: Type.Optional(Size),
          sort: Type.Optional(Sort),
          locationId: Type.Optional(LocationId),
          powerSourceId: Type.Optional(PowerSourceId),
        }),
        response: { 200: Place, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const place = await deps.places.update(request.params.id, request.body);
        if (place === null) return reply.code(404).send(NotFound);
        await deps.farm.refreshAll();
        return place;
      } catch (error) {
        // A rule refuses a resize that would leave a printer outside the place, or an unknown location.
        if (error instanceof PlaceRuleError) {
          return reply.code(400).send(fail(placeRuleCode(error), error.message));
        }
        if (error instanceof PowerSourceRuleError) {
          return reply.code(400).send(powerSourceRuleBody(error));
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
        description:
          'Deletes a place. Its printers stay and have no place until they are moved. A place with ' +
          'an open print block cannot be deleted (409 `place_has_blocks`); lift the block first. ' +
          'While the print blocks feature is off its blocks are lifted with it.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        // With print blocks off nobody can lift a block by hand, so the delete lifts it.
        await deps.blocks.load();
        const liftBlocks = !deps.blocks.featureOn();
        if (!(await deps.places.delete(request.params.id, deps.clock.now(), { liftBlocks }))) {
          return reply.code(404).send(NotFound);
        }
      } catch (error) {
        if (error instanceof PlaceRuleError) {
          return reply.code(409).send(fail(placeRuleCode(error), error.message));
        }
        throw error;
      }
      await deps.farm.refreshAll();
      return reply.code(204).send(null);
    },
  );
}
