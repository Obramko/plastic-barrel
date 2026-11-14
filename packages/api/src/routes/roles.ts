import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { builtinRole, isBuiltinRole } from '@plastic-barrel/core';
import { type AccountRepository, AccountRuleError, type RoleRecord } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { fail } from '../errors.ts';
import { ErrorBody, Labels, Role } from '../schemas.ts';

const config = { permission: 'roles.manage' as const };
/** The user form needs the list and the two permissions are equally strong, so either may read it. */
const readConfig = { permission: ['roles.manage', 'users.manage', 'kiosks.manage'] as const };
const NameParams = Type.Object({ name: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,39}$' }) });
/**
 * Any name: the farm's permission registry decides which are known, and a role may keep a name a
 * later version dropped (see AccountRepository.updateRole).
 */
const PermissionList = Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { maxItems: 200 });

function unique(permissions: string[] | undefined): string[] | undefined {
  return permissions === undefined ? undefined : [...new Set(permissions)];
}

function toRole(role: RoleRecord, kioskCounts: ReadonlyMap<string, number>) {
  const kioskCount = kioskCounts.get(role.name) ?? 0;
  return {
    ...role,
    userCount: Math.max(0, role.userCount - kioskCount),
    kioskCount,
    builtin: isBuiltinRole(role.name),
  };
}

function refuse(reply: FastifyReply, error: AccountRuleError) {
  return reply
    .code(error.code === 'role_not_found' ? 404 : 400)
    .send(fail(error.code, error.message));
}

export function roleRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    accountChanges: AccountChanges;
    /** Holders of each role that are kiosk accounts; none without kiosks. */
    kioskCounts?: () => Promise<ReadonlyMap<string, number>>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const kioskCounts = async () => (await deps.kioskCounts?.()) ?? new Map<string, number>();

  api.get(
    '/api/roles',
    { config: readConfig, schema: { tags: ['roles'], response: { 200: Type.Array(Role) } } },
    async () => {
      const [roles, kiosks] = await Promise.all([deps.accounts.listRoles(), kioskCounts()]);
      return roles.map((role) => toRole(role, kiosks));
    },
  );

  api.post(
    '/api/roles',
    {
      config,
      schema: {
        tags: ['roles'],
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 64 }),
          labels: Labels,
          permissions: Type.Optional(PermissionList),
        }),
        response: { 201: Role, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const { name, labels, permissions } = request.body;
        const role = await deps.accounts.createRole(name, {
          labels,
          permissions: unique(permissions),
        });
        deps.accountChanges.emit();
        return reply.code(201).send(toRole(role, await kioskCounts()));
      } catch (error) {
        if (error instanceof AccountRuleError) return refuse(reply, error);
        throw error;
      }
    },
  );

  api.put(
    '/api/roles/:name',
    {
      config,
      schema: {
        tags: ['roles'],
        params: NameParams,
        body: Type.Object({
          labels: Type.Optional(Labels),
          permissions: Type.Optional(PermissionList),
        }),
        response: { 200: Role, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        const { labels, permissions } = request.body;
        const role = await deps.accounts.updateRole(request.params.name, {
          labels,
          permissions: unique(permissions),
        });
        deps.accountChanges.emit();
        return toRole(role, await kioskCounts());
      } catch (error) {
        if (error instanceof AccountRuleError) return refuse(reply, error);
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
        if (error instanceof AccountRuleError) return refuse(reply, error);
        throw error;
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/roles/:name/restore',
    {
      config,
      schema: {
        tags: ['roles'],
        params: NameParams,
        response: { 200: Role, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const def = builtinRole(request.params.name);
      if (def === undefined)
        return reply
          .code(404)
          .send(fail('role_not_found', `${request.params.name} is not a built-in role`));
      try {
        const role = await deps.accounts.restoreBuiltinRole(def);
        deps.accountChanges.emit();
        return toRole(role, await kioskCounts());
      } catch (error) {
        if (error instanceof AccountRuleError) return refuse(reply, error);
        throw error;
      }
    },
  );
}
