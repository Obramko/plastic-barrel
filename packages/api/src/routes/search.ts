import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { type SearchDeps, searchFarm } from '../search.ts';

const Hit = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.Union([Type.String(), Type.Null()], {
    description: 'Null for a queue the farm made, which goes by its `preset`.',
  }),
  match: Type.Union([Type.Literal('start'), Type.Literal('word'), Type.Literal('inside')], {
    description:
      'How well the name matches: it starts with the text, has a word that starts with its first word, or holds it inside.',
  }),
  archived: Type.Boolean({ description: 'Archived; for an order, done or cancelled.' }),
  aside: Type.Union([Type.String(), Type.Null()], {
    description:
      'The customer of an order or a product, the printer profile of a plate, the location or printer of a queue.',
  }),
  state: Type.Optional(
    Type.Union(
      [
        Type.Literal('active'),
        Type.Literal('paused'),
        Type.Literal('done'),
        Type.Literal('cancelled'),
      ],
      { description: 'Orders only.' },
    ),
  ),
  progress: Type.Optional(
    Type.Object(
      { made: Type.Integer(), quantity: Type.Integer() },
      { description: 'Orders only: whole kits or parts made of those ordered.' },
    ),
  ),
  preset: Type.Optional(
    Type.Union(
      [
        Type.Literal('manual'),
        Type.Literal('day'),
        Type.Literal('night'),
        Type.Literal('rest'),
        Type.Null(),
      ],
      { description: 'Queues only.' },
    ),
  ),
  owner: Type.Optional(
    Type.Object(
      {
        kind: Type.Union([Type.Literal('location'), Type.Literal('printer')]),
        id: Type.String({ format: 'uuid' }),
        name: Type.String(),
      },
      { description: 'Queues only: the location or printer the queue belongs to.' },
    ),
  ),
});

/** Finds things on the farm by a part of their name (quick search spec 7). */
export function searchRoutes(app: FastifyInstance, deps: SearchDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  api.get(
    '/api/search',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['search'],
        description:
          'Finds printers, orders, products, parts, plates, customers and queues by a part of their name, whatever the case, words in any order. The answer has only what the caller’s permissions show: `printers.view`, `orders.view`, `catalog.view` for the catalog and customers, `queues.view`. Archived printers are left out; other archived things and closed orders come last. When nothing matches, the text is tried as typed on the other keyboard layout (Ukrainian or US), and `query` says what was searched.',
        querystring: Type.Object({ q: Type.String({ minLength: 1, maxLength: 100 }) }),
        response: {
          200: Type.Object({
            query: Type.String({ description: 'The text searched for.' }),
            sections: Type.Array(
              Type.Object({
                kind: Type.Union([
                  Type.Literal('printer'),
                  Type.Literal('order'),
                  Type.Literal('product'),
                  Type.Literal('part'),
                  Type.Literal('plate'),
                  Type.Literal('customer'),
                  Type.Literal('queue'),
                ]),
                total: Type.Integer({ description: 'All matches; `hits` holds the first 20.' }),
                hits: Type.Array(Hit),
              }),
              { description: 'One per kind with a match, best matches first.' },
            ),
          }),
        },
      },
    },
    async (request) =>
      searchFarm(deps, (request.principal as Principal).permissions, request.query.q),
  );
}
