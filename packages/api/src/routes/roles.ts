import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type AccountRepository, AccountRuleError } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { fail } from '../errors.ts';
import { ErrorBody, PermissionName, Role } from '../schemas.ts';

const config = { permission: 'roles.manage' as const };
const NameParams = Type.Object({ name: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,39}$' }) });

export function roleRoutes(
  app: FastifyInstance,
  deps: { accounts: AccountRepository; accountChanges: AccountChanges },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/roles',
    { config, schema: { tags: ['roles'], response: { 200: Type.Array(Role) } } },
    async () => deps.accounts.listRoles(),
  );

  api.put(
    '/api/roles/:name',
    {
      config,
      schema: {
        tags: ['roles'],
        params: NameParams,
        body: Type.Object({ permissions: Type.Array(PermissionName) }),
        response: { 200: Role, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const role = await deps.accounts.upsertRole(request.params.name, [
          ...new Set(request.body.permissions),
        ]);
        deps.accountChanges.emit();
        return role;
      } catch (error) {
        if (error instanceof AccountRuleError)
          return reply.code(400).send(fail(error.code, error.message));
        throw error;
      }
    },
  );

  api.delete(
    '/api/roles/:name',
    {
      config,
      schema: {
        tags: ['roles'],
        params: NameParams,
        response: { 204: Type.Null(), 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        await deps.accounts.deleteRole(request.params.name);
      } catch (error) {
        if (error instanceof AccountRuleError)
          return reply.code(400).send(fail(error.code, error.message));
        throw error;
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );
}
