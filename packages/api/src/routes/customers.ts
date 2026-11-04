import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Customer } from '@plastic-barrel/core';
import { CatalogRuleError, type CustomerRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { DisplayName, ErrorBody, IdParams } from '../schemas.ts';
import { sendCatalogRuleError } from './catalog-rules.ts';

const subject = { notFound: 'customer_not_found', inUse: 'customer_in_use' } as const;

/** A customer as the API sends it (M2a spec 2.3). */
export const CustomerSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  archived: Type.Boolean({ description: 'Archived customers stay on what already names them.' }),
});

function customerOut(customer: Customer) {
  return { id: customer.id, name: customer.name, archived: customer.archived };
}

/**
 * Customers. Everyone signed in reads them; `catalog.manage` creates, renames, archives and deletes
 * them.
 */
export function customerRoutes(
  app: FastifyInstance,
  deps: { customers: CustomerRepository },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['customers'];

  api.get(
    '/api/customers',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description: 'Every customer, archived ones included, by name.',
        response: { 200: Type.Array(CustomerSchema) },
      },
    },
    async () => (await deps.customers.list()).map(customerOut),
  );

  api.post(
    '/api/customers',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags,
        description: 'Adds a customer. Names are unique without regard to case (409 `name_taken`).',
        body: Type.Object({ name: DisplayName }),
        response: { 201: CustomerSchema, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const created = await deps.customers.create(request.body.name);
        return reply.code(201).send(customerOut(created));
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.patch(
    '/api/customers/:id',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags,
        description: 'Renames a customer, archives it or restores it; fields left out stay.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          archived: Type.Optional(Type.Boolean()),
        }),
        response: { 200: CustomerSchema, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      try {
        let customer = await deps.customers.get(id);
        if (customer === null) throw new CatalogRuleError('not_found', 'No such customer');
        if (request.body.name !== undefined) {
          customer = await deps.customers.rename(id, request.body.name);
        }
        if (request.body.archived !== undefined) {
          customer = await deps.customers.archive(id, request.body.archived);
        }
        return customerOut(customer);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );

  api.delete(
    '/api/customers/:id',
    {
      config: { permission: 'catalog.manage' },
      schema: {
        tags,
        description:
          'Deletes a customer nothing names. One a product or an order names answers 409 ' +
          '`customer_in_use`; archive it instead (M2a spec 3.7).',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.customers.delete(request.params.id);
        return reply.code(204).send(null);
      } catch (error) {
        if (error instanceof CatalogRuleError) return sendCatalogRuleError(reply, error, subject);
        throw error;
      }
    },
  );
}
