import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import { type AccountRepository, NO_PASSWORD } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../auth/passwords.ts';
import { type Principal, SESSION_COOKIE } from '../auth/plugin.ts';
import { startSession } from '../auth/sessions.ts';
import type { SignInThrottle } from '../auth/sign-in-throttle.ts';
import { fail, TooManyAttempts } from '../errors.ts';
import { ErrorBody, Me, NewPassword, Password, Username } from '../schemas.ts';

function me(principal: Principal) {
  return {
    id: principal.userId,
    username: principal.username,
    roles: principal.roles,
    permissions: [...principal.permissions].sort(),
    kiosk:
      principal.kiosk === null
        ? null
        : {
            id: principal.kiosk.id,
            name: principal.kiosk.name,
            kind: principal.kiosk.kind,
            screenName: principal.kiosk.screenName,
          },
  };
}

/** Refuses a password check while its account or address is locked (429 with `Retry-After`). */
export function tooManyAttempts(reply: FastifyReply, retryAfterSec: number) {
  return reply
    .code(429)
    .header('retry-after', String(retryAfterSec))
    .send({
      ...fail('too_many_attempts', 'Too many failed sign-in attempts; try again later'),
      retryAfterSec,
    });
}

export function authRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    accountChanges: AccountChanges;
    clock: Clock;
    cookieSecure: boolean;
    signInThrottle: SignInThrottle;
    /** The client's address, through trusted proxies only; the counts of the throttle key on it. */
    clientAddress: (request: FastifyRequest) => string;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const throttle = deps.signInThrottle;

  api.post(
    '/api/auth/login',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        body: Type.Object({ username: Username, password: Password }),
        response: { 200: Me, 401: ErrorBody, 429: TooManyAttempts },
      },
    },
    async (request, reply) => {
      const { username } = request.body;
      const address = deps.clientAddress(request);
      // Checked before the password and keyed by the name as typed, so a lock is the same for an
      // account that does not exist.
      const locked = throttle.check(username, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const user = await deps.accounts.findUserByUsername(username);
      // A kiosk, or a user that signing in with Google created, has no password; check against the dummy hash so it takes the time an unknown name
      // takes, and refuse it the same way.
      const usable = user !== null && user.passwordHash !== NO_PASSWORD;
      // Verify against a dummy hash for unknown users so both failures take the same time.
      const valid = await verifyPassword(
        request.body.password,
        usable ? user.passwordHash : DUMMY_HASH,
      );
      // A blocked person hears the same as for a wrong password: anything else would tell someone
      // who tries leaked passwords that this one is right.
      if (user === null || !usable || !valid || user.blocked) {
        const verdict = throttle.fail(username, address);
        if (verdict.locked) return tooManyAttempts(reply, verdict.retryAfterSec);
        return reply.code(401).send(fail('invalid_credentials', 'Invalid username or password'));
      }
      throttle.succeed(username, address);
      await startSession(reply, user.id, deps);
      const loaded = await deps.accounts.getUser(user.id);
      return {
        id: user.id,
        username: loaded?.username ?? request.body.username,
        roles: loaded?.roles ?? [],
        permissions: loaded?.permissions ?? [],
        kiosk: null,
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
        description:
          'Changes your password, or sets the first one of an account that has none, such as one that signing in with Google created; then `currentPassword` is not needed.',
        body: Type.Object({
          currentPassword: Type.Optional(Password),
          newPassword: NewPassword,
          /** Signs the person out everywhere but here; API tokens are kept either way. */
          endOtherSessions: Type.Boolean(),
        }),
        response: { 204: Type.Null(), 400: ErrorBody, 403: ErrorBody, 429: TooManyAttempts },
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
      // The same counts as signing in: a guess here is a guess at the sign-in page.
      const address = deps.clientAddress(request);
      const locked = throttle.check(principal.username, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const user = await deps.accounts.findUserByUsername(principal.username);
      // An account without a password, which only signing in with Google creates (kiosk screens
      // never reach this route), sets its first one with nothing to check.
      const first = user !== null && user.passwordHash === NO_PASSWORD;
      // The same full check as signing in, so guessing here is no cheaper than at the sign-in page.
      const valid =
        first ||
        (await verifyPassword(
          request.body.currentPassword ?? '',
          user?.passwordHash ?? DUMMY_HASH,
        ));
      if (user === null || user.id !== principal.userId || !valid) {
        const verdict = throttle.fail(principal.username, address);
        if (verdict.locked) return tooManyAttempts(reply, verdict.retryAfterSec);
        return reply
          .code(400)
          .send(fail('wrong_current_password', 'The current password is wrong'));
      }
      throttle.succeed(principal.username, address);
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
      const principal = request.principal;
      // Only a person without a role can be waiting for one; nobody else costs a lookup.
      const waiting =
        principal.kiosk === null && principal.roles.length === 0
          ? ((await deps.accounts.getUser(principal.userId))?.awaitingRoleSince ?? null)
          : null;
      return { ...me(principal), awaitingRoleSince: waiting };
    },
  );
}
