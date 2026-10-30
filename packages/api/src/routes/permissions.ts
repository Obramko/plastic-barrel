import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { PermissionRegistry } from '../permissions.ts';
import { Labels } from '../schemas.ts';

const config = { permission: 'authenticated' as const };

const PermissionInfo = Type.Object({
  name: Type.String(),
  labels: Labels,
  hints: Labels,
});

export function permissionRoutes(
  app: FastifyInstance,
  deps: { permissions: PermissionRegistry },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/permissions',
    { config, schema: { tags: ['permissions'], response: { 200: Type.Array(PermissionInfo) } } },
    async () => deps.permissions.list(),
  );
}
