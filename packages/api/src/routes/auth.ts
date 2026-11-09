import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import type { AccountRepository } from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../auth/passwords.ts';
import { type Principal, SESSION_COOKIE } from '../auth/plugin.ts';
import { newToken } from '../auth/tokens.ts';
import { fail } from '../errors.ts';
import { ErrorBody, Me, NewPassword, Password, Username } from '../schemas.ts';

const SESSION_DAYS = 14;

function me(principal: Principal) {
  return {
    id: principal.userId,
    username: principal.username,
    roles: principal.roles,
    permissions: [...principal.permissions].sort(),
  };
}

export function authRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    accountChanges: AccountChanges;
    clock: Clock;
    cookieSecure: boolean;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.post(
    '/api/auth/login',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        body: Type.Object({ username: Username, password: Password }),
        response: { 200: Me, 401: ErrorBody },
      },
    },
    async (request, reply) => {
      const user = await deps.accounts.findUserByUsername(request.body.username);
      // Verify against a dummy hash for unknown users so both failures take the same time.
      const valid = await verifyPassword(request.body.password, user?.passwordHash ?? DUMMY_HASH);
      if (user === null || !valid) {
        return reply.code(401).send(fail('invalid_credentials', 'Invalid username or password'));
      }
      const session = newToken();
      const expiresAt = new Date(deps.clock.now().getTime() + SESSION_DAYS * 24 * 3600 * 1000);
      await deps.accounts.createSession(user.id, session.hash, expiresAt);
      reply.setCookie(SESSION_COOKIE, session.value, {
        httpOnly: true,
        sameSite: 'lax',
        secure: deps.cookieSecure,
        path: '/',
        expires: expiresAt,
      });
      const loaded = await deps.accounts.getUser(user.id);
      return {
        id: user.id,
        username: loaded?.username ?? request.body.username,
        roles: loaded?.roles ?? [],
        permissions: loaded?.permissions ?? [],
      };
    },
  );

  api.post(
    '/api/auth/logout',
    { config: { permission: null }, schema: { tags: ['auth'], response: { 204: Type.Null() } } },
    async (request, reply) => {
      if (request.principal?.sessionHash) {
        await deps.accounts.deleteSession(request.principal.sessionHash);
      }
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/auth/password',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['auth'],
        body: Type.Object({
          currentPassword: Password,
          newPassword: NewPassword,
          /** Signs the person out everywhere but here; API tokens are kept either way. */
          endOtherSessions: Type.Boolean(),
        }),
        response: { 204: Type.Null(), 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      // A token may be leaked or narrow; a password is changed by the person in a browser session.
      if (principal?.via !== 'session' || principal.sessionHash === null) {
        return reply
          .code(403)
          .send(fail('session_required', 'Change your password from a signed-in session'));
      }
      const user = await deps.accounts.findUserByUsername(principal.username);
      // The same full check as signing in, so guessing here is no cheaper than at the sign-in page.
      const valid = await verifyPassword(
        request.body.currentPassword,
        user?.passwordHash ?? DUMMY_HASH,
      );
      if (user === null || user.id !== principal.userId || !valid) {
        return reply
          .code(400)
          .send(fail('wrong_current_password', 'The current password is wrong'));
      }
      await deps.accounts.setPassword(user.id, await hashPassword(request.body.newPassword));
      if (request.body.endOtherSessions) {
        const ended = await deps.accounts.deleteOtherSessions(user.id, principal.sessionHash);
        // Event streams of the ended sessions close now instead of at their next re-check.
        if (ended > 0) deps.accountChanges.emit();
      }
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/auth/me',
    {
      config: { permission: null },
      schema: { tags: ['auth'], response: { 200: Me, 401: ErrorBody } },
    },
    async (request, reply) => {
      if (request.principal === null) {
        return reply.code(401).send(fail('authentication_required', 'Authentication required'));
      }
      return me(request.principal);
    },
  );
}
