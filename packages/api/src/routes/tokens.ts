import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type { AccountRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { newToken } from '../auth/tokens.ts';
import { fail } from '../errors.ts';
import { DisplayName, ErrorBody, IdParams, PermissionName, Token } from '../schemas.ts';

const config = { permission: 'tokens.own' as const };

export function tokenRoutes(
  app: FastifyInstance,
  deps: { accounts: AccountRepository; accountChanges: AccountChanges; clock: Clock },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/tokens',
    { config, schema: { tags: ['tokens'], response: { 200: Type.Array(Token) } } },
    async (request) => deps.accounts.listTokens(request.principal?.userId ?? ''),
  );

  api.post(
    '/api/tokens',
    {
      config,
      schema: {
        tags: ['tokens'],
        body: Type.Object({
          name: DisplayName,
          permissions: Type.Array(PermissionName),
        }),
        response: {
          201: Type.Intersect([Token, Type.Object({ token: Type.String() })]),
          400: ErrorBody,
          401: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null)
        return reply.code(401).send(fail('authentication_required', 'Authentication required'));
      const excess = request.body.permissions.filter((p) => !principal.permissions.has(p));
      if (excess.length > 0) {
        return reply
          .code(400)
          .send(fail('permissions_not_held', `You do not have: ${excess.join(', ')}`));
      }
      const token = newToken();
      const record = await deps.accounts.createToken(
        principal.userId,
        request.body.name,
        token.hash,
        [...new Set(request.body.permissions)],
        deps.clock.now(),
      );
      return reply.code(201).send({ ...record, token: token.value });
    },
  );

  api.delete(
    '/api/tokens/:id',
    { config, schema: { tags: ['tokens'], params: IdParams, response: { 204: Type.Null() } } },
    async (request, reply) => {
      await deps.accounts.deleteToken(request.principal?.userId ?? '', request.params.id);
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );
}
