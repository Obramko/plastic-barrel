import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, type FarmRuntime, isValidSetting, type Location } from '@plastic-barrel/core';
import { type LocationRepository, LocationRuleError } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { DateTime, DisplayName, ErrorBody, IdParams } from '../schemas.ts';

const NotFound = fail('location_not_found', 'No such location');

/** A location as the API sends it (scheduler design, section 2). */
export const LocationSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  timeZone: Type.Union([Type.String(), Type.Null()], {
    description: 'An IANA zone such as `Europe/Paris`; `null` follows the farm time zone.',
  }),
  isDefault: Type.Boolean({
    description: 'The location new places and printers go to. Exactly one location has it.',
  }),
  sort: Type.Integer({ description: 'Order in lists; lower comes first.' }),
  lastVisitAt: Type.Union([DateTime, Type.Null()], {
    description: 'When someone last went to the farm at this location, or `null`.',
  }),
});

// `null` comes first: the body parser coerces a `null` to "" for a string branch that is tried before it.
const TimeZone = Type.Union([Type.Null(), Type.String({ maxLength: 64 })], {
  description:
    'An IANA zone such as `Europe/Paris`, checked like the `timeZone` setting (a UTC offset such as ' +
    '`+02:00` is refused); `null` follows the farm time zone.',
});

const Sort = Type.Integer({
  minimum: -1_000_000,
  maximum: 1_000_000,
  description: 'Order in lists; lower comes first.',
});

function locationOut(location: Location) {
  return {
    id: location.id,
    name: location.name,
    timeZone: location.timeZone,
    isDefault: location.isDefault,
    sort: location.sort,
    lastVisitAt: location.lastVisitAt,
  };
}

const BadZone = fail('invalid_setting', 'The time zone is not an IANA zone such as Europe/Paris');

function badZone(timeZone: string | null | undefined): boolean {
  return typeof timeZone === 'string' && !isValidSetting('timeZone', timeZone);
}

/**
 * Locations: the sites a farm spans, each with its own time zone and visit schedule. Everyone who sees
 * printers reads them; `locations.manage` creates, changes and deletes them.
 */
export function locationRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    farm: FarmRuntime;
    locations: LocationRepository;
    blocks: Pick<PrintBlocks, 'changed'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['locations'];

  api.get(
    '/api/locations',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'Every location, in the order of `sort`. The default location is always there.',
        response: { 200: Type.Array(LocationSchema) },
      },
    },
    async () => (await deps.locations.list()).map(locationOut),
  );

  api.post(
    '/api/locations',
    {
      config: { permission: 'locations.manage' },
      schema: {
        tags,
        description: 'Adds a location. Without a `timeZone` it follows the farm time zone.',
        body: Type.Object({ name: DisplayName, timeZone: Type.Optional(TimeZone) }),
        response: { 201: LocationSchema, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { name, timeZone = null } = request.body;
      if (badZone(timeZone)) return reply.code(400).send(BadZone);
      const created = await deps.locations.create({ name, timeZone });
      await deps.farm.refreshAll();
      return reply.code(201).send(locationOut(created));
    },
  );

  api.put(
    '/api/locations/:id',
    {
      config: { permission: 'locations.manage' },
      schema: {
        tags,
        description:
          'Changes the fields that are sent and keeps the others. The default location can be ' +
          'renamed and given a time zone like any other.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          timeZone: Type.Optional(TimeZone),
          sort: Type.Optional(Sort),
        }),
        response: { 200: LocationSchema, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (badZone(request.body.timeZone)) return reply.code(400).send(BadZone);
      const changed = await deps.locations.update(request.params.id, request.body);
      if (changed === null) return reply.code(404).send(NotFound);
      await deps.farm.refreshAll();
      return locationOut(changed);
    },
  );

  api.delete(
    '/api/locations/:id',
    {
      config: { permission: 'locations.manage' },
      schema: {
        tags,
        description:
          'Deletes a location. The default location cannot be deleted (409 `location_is_default`), ' +
          'and neither can one that still has places (409 `location_has_places`); move or delete ' +
          'its places first, nor one whose power source a printer elsewhere still uses (409 ' +
          '`location_power_in_use`). The print blocks set on the location are lifted with it.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.locations.get(request.params.id)) === null) {
        return reply.code(404).send(NotFound);
      }
      let lifted: string[];
      try {
        lifted = await deps.locations.remove(request.params.id, deps.clock.now());
      } catch (error) {
        if (error instanceof LocationRuleError) {
          return reply.code(409).send(fail(`location_${error.code}`, error.message));
        }
        throw error;
      }
      // The blocks kept in memory are read again, as after a block route.
      for (const blockId of lifted) await deps.blocks.changed(blockId);
      await deps.farm.refreshAll();
      return reply.code(204).send(null);
    },
  );
}
