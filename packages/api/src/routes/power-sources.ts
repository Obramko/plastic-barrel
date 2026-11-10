import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FarmRuntime, PowerBudget, PowerSource } from '@plastic-barrel/core';
import {
  type LocationRepository,
  type PlaceRepository,
  type PowerSourceRepository,
  PowerSourceRuleError,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';

const NotFound = fail('power_source_not_found', 'No such power source');

/** A power source as the API sends it (scheduler design, section 7). */
export const PowerSourceSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  locationId: Type.String({ format: 'uuid' }),
  name: Type.String(),
  capacity: Type.Integer({
    minimum: 1,
    description:
      'How many units of start cost the printers on this source may hold at once while they heat.',
  }),
});

const Named = Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() });

const ListedSource = Type.Object({
  ...PowerSourceSchema.properties,
  heating: Type.Integer({
    minimum: 0,
    description:
      'Units of start cost held now: the sum of the start costs of the printers on this source ' +
      'whose beds the manager is heating up and that have not reached their target yet.',
  }),
  drawing: Type.Array(Named, {
    description:
      'The printers that draw from the source: their own, through their place or through their location.',
  }),
  serves: Type.Object(
    {
      location: Type.Boolean({ description: 'Whether the source is set on its location.' }),
      places: Type.Array(Named),
      printers: Type.Array(Named, { description: 'Printers that have it as their own source.' }),
    },
    { description: 'Where the source is set.' },
  ),
});

const Capacity = Type.Integer({
  minimum: 1,
  maximum: 1_000_000,
  description: 'Units of start cost that may be held at once; at least 1.',
});

function sourceOut(source: PowerSource) {
  return {
    id: source.id,
    locationId: source.locationId,
    name: source.name,
    capacity: source.capacity,
  };
}

/** The status a refused change answers with: 409 for a source in use, 400 for the rest. */
export function powerSourceRuleStatus(error: PowerSourceRuleError): 400 | 409 {
  return error.code === 'in_use' ? 409 : 400;
}

/** The error body of a refused change; a source in use is named differently from an unknown one. */
export function powerSourceRuleBody(error: PowerSourceRuleError) {
  switch (error.code) {
    case 'in_use':
      return fail('power_source_in_use', error.message);
    case 'other_location':
      return fail('power_source_other_location', error.message);
    case 'unknown_power_source':
      return fail('unknown_power_source', error.message);
    case 'unknown_location':
      return fail('unknown_location', error.message);
  }
}

/**
 * Power sources: the circuits that limit how many printers of a location heat at once. Everyone who
 * sees printers reads them; `power.manage` creates, changes and deletes them.
 */
export function powerSourceRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    power: PowerBudget;
    powerSources: PowerSourceRepository;
    locations: LocationRepository;
    places: PlaceRepository;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['power sources'];

  api.get(
    '/api/power-sources',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'Every power source of every location, by name, with where it is set, the printers ' +
          'that draw from it and how much of it they hold now.',
        response: { 200: Type.Array(ListedSource) },
      },
    },
    async () => {
      const [sources, locations, places] = await Promise.all([
        deps.powerSources.list(),
        deps.locations.list(),
        deps.places.list(),
      ]);
      const views = deps.farm.views();
      return sources.map((source) => {
        const drawing = views.filter((view) => view.power?.sourceId === source.id);
        return {
          ...sourceOut(source),
          heating: deps.power.held(source.id),
          drawing: drawing.map((view) => ({ id: view.id, name: view.name })),
          serves: {
            location: locations.some((location) => location.powerSourceId === source.id),
            places: places
              .filter((place) => place.powerSourceId === source.id)
              .map((place) => ({ id: place.id, name: place.name })),
            printers: drawing
              .filter((view) => view.power?.from === 'printer')
              .map((view) => ({ id: view.id, name: view.name })),
          },
        };
      });
    },
  );

  api.post(
    '/api/power-sources',
    {
      config: { permission: 'power.manage' },
      schema: {
        tags,
        description:
          'Adds a power source to a location. Printers of that location can then draw from it ' +
          '(`powerSourceId` on a printer).',
        body: Type.Object({
          locationId: Type.String({ format: 'uuid' }),
          name: DisplayName,
          capacity: Capacity,
        }),
        response: { 201: PowerSourceSchema, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      let created: PowerSource;
      try {
        created = await deps.powerSources.create(request.body);
      } catch (error) {
        if (error instanceof PowerSourceRuleError) {
          return reply.code(400).send(powerSourceRuleBody(error));
        }
        throw error;
      }
      await deps.farm.refreshAll();
      await deps.farm.announcePowerChanged(created.id);
      return reply.code(201).send(sourceOut(created));
    },
  );

  api.put(
    '/api/power-sources/:id',
    {
      config: { permission: 'power.manage' },
      schema: {
        tags,
        description:
          'Changes the fields that are sent and keeps the others. A new capacity makes the ' +
          'scheduler plan again. A source stays in its location.',
        params: IdParams,
        body: Type.Object({ name: Type.Optional(DisplayName), capacity: Type.Optional(Capacity) }),
        response: { 200: PowerSourceSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const before = await deps.powerSources.get(request.params.id);
      if (before === null) return reply.code(404).send(NotFound);
      const changed = await deps.powerSources.update(request.params.id, request.body);
      if (changed === null) return reply.code(404).send(NotFound);
      await deps.farm.refreshAll();
      if (changed.capacity !== before.capacity) {
        await deps.farm.announcePowerChanged(changed.id);
      }
      return sourceOut(changed);
    },
  );

  api.delete(
    '/api/power-sources/:id',
    {
      config: { permission: 'power.manage' },
      schema: {
        tags,
        description:
          'Deletes a power source. One that is set on a printer, a place or its location cannot ' +
          'be deleted (409 `power_source_in_use`); give them another source or none first.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.powerSources.get(request.params.id)) === null) {
        return reply.code(404).send(NotFound);
      }
      try {
        await deps.powerSources.remove(request.params.id);
      } catch (error) {
        if (error instanceof PowerSourceRuleError) {
          return reply.code(409).send(powerSourceRuleBody(error));
        }
        throw error;
      }
      await deps.farm.refreshAll();
      await deps.farm.announcePowerChanged(request.params.id);
      return reply.code(204).send(null);
    },
  );
}
