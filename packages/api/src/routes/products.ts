import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Product } from '@plastic-barrel/core';
import { CatalogRuleError, type ProductRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';
import { type CatalogSubject, sendCatalogRuleError } from './catalog-rules.ts';

const subject: CatalogSubject = { notFound: 'product_not_found', inUse: 'product_in_use' };

const MarginSchema = Type.Union(
  [
    Type.Object({
      kind: Type.Union([Type.Literal('percent'), Type.Literal('count')]),
      value: Type.Integer({ minimum: 0, maximum: 10_000 }),
    }),
    Type.Null(),
  ],
  {
    description:
      'Extra parts printed on top of a batch (M2a spec 2.2): `percent` adds ceil(kits × quantity × ' +
      'value / 100), `count` adds `value` per batch whatever its size; null for none. A 10% margin ' +
      'on feather clip A in a batch of 3 cat wands plans 4 clips.',
  },
);

const BomLineSchema = Type.Object({
  partId: Type.String({ format: 'uuid' }),
  quantity: Type.Integer({ minimum: 1, maximum: 10_000, description: 'How many go in one kit.' }),
  margin: MarginSchema,
});

const Lines = Type.Array(BomLineSchema, {
  maxItems: 200,
  description: 'The BOM lines; a part appears once per product.',
});

/** A product as the API sends it (M2a spec 2.2). */
export const ProductSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  customerId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  archived: Type.Boolean({ description: 'An archived product goes in no new order.' }),
  lines: Type.Array(BomLineSchema, { description: 'The BOM lines, by part name.' }),
});

function productOut(product: Product) {
  return {
    id: product.id,
    name: product.name,
    customerId: product.customerId,
    archived: product.archived,
    lines: product.lines.map((line) => ({
      partId: line.partId,
      quantity: line.quantity,
      margin: line.margin === null ? null : { kind: line.margin.kind, value: line.margin.value },
    })),
  };
}

/** Products and their BOM lines. Everyone signed in reads them; `catalog.manage` changes them. */
export function productRoutes(app: FastifyInstance, deps: { products: ProductRepository }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['products'];
  const manage = { permission: 'catalog.manage' } as const;
  const refused = { 400: ErrorBody, 404: ErrorBody } as const;

  api.get(
    '/api/products',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Products by name with their lines. `archived` keeps only archived or only active ones.',
        querystring: Type.Object({ archived: Type.Optional(Type.Boolean()) }),
        response: { 200: Type.Array(ProductSchema) },
      },
    },
    async (request) => {
      const { archived } = request.query;
      const products = await deps.products.list(archived === undefined ? {} : { archived });
      return products.map(productOut);
    },
  );

  api.post(
    '/api/products',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a product. 400 `duplicate_part` for a part on two lines, `archived_part` for an ' +
          'archived part, `unknown_part` and `unknown_customer` for ids that do not exist.',
        body: Type.Object({
          name: DisplayName,
          customerId: Type.Optional(
            Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
              description: 'The customer a new order takes; left out or null for none.',
            }),
          ),
          lines: Lines,
        }),
        response: { 201: ProductSchema, ...refused },
      },
    },
    async (request, reply) => {
      try {
        const { customerId = null, ...rest } = request.body;
        return reply
          .code(201)
          .send(productOut(await deps.products.create({ ...rest, customerId })));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.get(
    '/api/products/:id',
    {
      config: { permission: 'authenticated' },
      schema: { tags, params: IdParams, response: { 200: ProductSchema, 404: ErrorBody } },
    },
    async (request, reply) => {
      const product = await deps.products.get(request.params.id);
      if (product === null) {
        return sendCatalogRuleError(
          reply,
          new CatalogRuleError('not_found', 'No such product'),
          subject,
        );
      }
      return productOut(product);
    },
  );

  api.patch(
    '/api/products/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Changes the fields that are sent and keeps the others. `lines` replaces the whole list; ' +
          'a part already on the product may stay on it after it was archived.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          customerId: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
          lines: Type.Optional(Lines),
          archived: Type.Optional(Type.Boolean()),
        }),
        response: { 200: ProductSchema, ...refused },
      },
    },
    async (request, reply) => {
      const { archived, ...changes } = request.body;
      try {
        let product = await deps.products.update(request.params.id, changes);
        if (archived !== undefined) product = await deps.products.archive(product.id, archived);
        return productOut(product);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.delete(
    '/api/products/:id',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Deletes a product nothing refers to, with its lines. One an order refers to answers 409 ' +
          '`product_in_use`; archive it instead (M2a spec 3.7).',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.products.delete(request.params.id);
        return reply.code(204).send(null);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );
}
