import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import {
  type AccountRepository,
  NO_PASSWORD,
  PASSKEYS_MAX,
  type PasskeyRepository,
} from '@plastic-barrel/db';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { CHALLENGE_TTL_MS, type Passkeys, passkeyHost } from '../auth/passkeys.ts';
import { verifyPassword } from '../auth/passwords.ts';
import type { Principal } from '../auth/plugin.ts';
import { startSession } from '../auth/sessions.ts';
import type { SignInThrottle } from '../auth/sign-in-throttle.ts';
import { fail, TooManyAttempts } from '../errors.ts';
import { DateTime, ErrorBody, IdParams, Me, Password } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { tooManyAttempts } from './auth.ts';

/** The cookie that names a challenge until the device answers it; it holds a random id only. */
export const CHALLENGE_COOKIE = 'pb_passkey';

/** The account name passkeys count their failures under in the sign-in throttle. */
const THROTTLE_ACCOUNT = 'passkey:';

const Passkey = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  works: Type.Boolean({
    description:
      'False when it was added under another host name than the farm has now, so browsers no longer offer it.',
  }),
  host: Type.String({ description: 'The host name it was added under.' }),
  createdAt: DateTime,
  lastUsedAt: Type.Union([DateTime, Type.Null()]),
});

const Options = (what: string) =>
  Type.Object({}, { additionalProperties: true, description: `${what}, as WebAuthn’s JSON.` });

const Part = Type.String({ maxLength: 100_000 });
const Id = Type.String({ minLength: 1, maxLength: 2000 });
/** What a browser answers, as the JSON form of `PublicKeyCredential`. */
const credential = <T extends Type.TProperties>(response: T) =>
  Type.Object({
    id: Id,
    rawId: Id,
    type: Type.Literal('public-key'),
    clientExtensionResults: Type.Object({}, { additionalProperties: true }),
    authenticatorAttachment: Type.Optional(
      Type.Union([Type.Literal('platform'), Type.Literal('cross-platform')]),
    ),
    response: Type.Object(response),
  });

const UNAVAILABLE = fail(
  'passkeys_unavailable',
  'Passkeys need a public address with HTTPS and a host name',
);
const REFUSED = fail('passkey_refused', 'The passkey was not accepted');

/** Adding, listing and removing passkeys, and signing in with one (accounts spec 5). */
export function passkeyRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    passkeys: PasskeyRepository;
    ceremonies: Passkeys;
    settings: SettingsService;
    signInThrottle: SignInThrottle;
    clock: Clock;
    cookieSecure: boolean;
    /** The client's address, through trusted proxies only; the throttle keys on it. */
    clientAddress: (request: FastifyRequest) => string;
    log: FastifyBaseLogger;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const throttle = deps.signInThrottle;
  const mine = { permission: 'authenticated' as const };

  const where = async () =>
    passkeyHost(effectiveSettings(await deps.settings.farm(), {}).publicUrl);

  /** A person at a browser, or null after refusing: a token or a kiosk never manages passkeys. */
  async function person(request: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    const principal = request.principal;
    if (principal?.via === 'session' && principal.kiosk === null) return principal;
    await reply
      .code(403)
      .send(fail('session_required', 'Manage your passkeys from a signed-in session'));
    return null;
  }

  function remember(reply: FastifyReply, id: string) {
    reply.setCookie(CHALLENGE_COOKIE, id, {
      httpOnly: true,
      sameSite: 'strict',
      secure: deps.cookieSecure,
      path: '/api',
      maxAge: CHALLENGE_TTL_MS / 1000,
    });
  }

  api.get(
    '/api/me/passkeys',
    {
      config: mine,
      schema: {
        tags: ['auth'],
        description:
          'Your passkeys, and whether passkeys can work on this farm. They need the farm’s public address to use HTTPS and a host name: `unavailable` is `no_address` when none is set, `not_https`, or `ip_address`; null when they work. `origin` is then the only address where the browser allows them. 403 `session_required` for an API token or a kiosk.',
        response: {
          200: Type.Object({
            unavailable: Type.Union([
              Type.Literal('no_address'),
              Type.Literal('not_https'),
              Type.Literal('ip_address'),
              Type.Null(),
            ]),
            origin: Type.Union([Type.String(), Type.Null()]),
            passkeys: Type.Array(Passkey),
          }),
          403: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const principal = await person(request, reply);
      if (principal === null) return reply;
      const at = await where();
      const host = typeof at === 'string' ? null : at.host;
      const passkeys = await deps.passkeys.listByUser(principal.userId);
      return {
        unavailable: typeof at === 'string' ? at : null,
        origin: typeof at === 'string' ? null : at.origin,
        passkeys: passkeys.map((passkey) => ({
          id: passkey.id,
          name: passkey.name,
          works: passkey.host === host,
          host: passkey.host,
          createdAt: passkey.createdAt,
          lastUsedAt: passkey.lastUsedAt,
        })),
      };
    },
  );

  api.post(
    '/api/me/passkeys/options',
    {
      config: mine,
      schema: {
        tags: ['auth'],
        description:
          'Starts adding a passkey: the options for the browser’s `navigator.credentials.create()`, with a challenge that works once within five minutes and only in this browser. An account with a password needs `currentPassword`, as a passkey outlives the session that adds it: 400 `wrong_current_password`, which counts like a wrong password at sign-in. 409 `passkeys_unavailable` when `GET /api/me/passkeys` says why, 409 `too_many_passkeys` at 20.',
        body: Type.Object({ currentPassword: Type.Optional(Password) }),
        response: {
          200: Options('Options for a new passkey'),
          400: ErrorBody,
          403: ErrorBody,
          409: ErrorBody,
          429: TooManyAttempts,
        },
      },
    },
    async (request, reply) => {
      const principal = await person(request, reply);
      if (principal === null) return reply;
      const at = await where();
      if (typeof at === 'string') return reply.code(409).send(UNAVAILABLE);
      // The same counts as signing in: a guess here is a guess at the sign-in page.
      const address = deps.clientAddress(request);
      const locked = throttle.check(principal.username, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const user = await deps.accounts.findUserByUsername(principal.username);
      const known = user !== null && user.id === principal.userId ? user : null;
      const right =
        known !== null &&
        (known.passwordHash === NO_PASSWORD ||
          (await verifyPassword(request.body.currentPassword ?? '', known.passwordHash)));
      if (!right) {
        const verdict = throttle.fail(principal.username, address);
        if (verdict.locked) return tooManyAttempts(reply, verdict.retryAfterSec);
        return reply
          .code(400)
          .send(fail('wrong_current_password', 'The current password is wrong'));
      }
      throttle.succeed(principal.username, address);
      const existing = await deps.passkeys.listByUser(principal.userId);
      if (existing.length >= PASSKEYS_MAX) {
        return reply
          .code(409)
          .send(fail('too_many_passkeys', `You have ${PASSKEYS_MAX} passkeys already`));
      }
      const started = await deps.ceremonies.startAdding(
        at,
        { id: principal.userId, username: principal.username },
        existing.filter((passkey) => passkey.host === at.host),
      );
      remember(reply, started.id);
      return { ...started.options };
    },
  );

  api.post(
    '/api/me/passkeys',
    {
      config: mine,
      schema: {
        tags: ['auth'],
        description:
          'Adds the passkey the browser made with the options of `POST /api/me/passkeys/options`. 400 `passkey_refused` when it does not answer this browser’s challenge or did not check the person.',
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 60, pattern: '\\S' }),
          credential: credential({
            clientDataJSON: Part,
            attestationObject: Part,
            transports: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 })),
          }),
        }),
        response: { 201: Passkey, 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = await person(request, reply);
      if (principal === null) return reply;
      const checked = await deps.ceremonies.finishAdding(
        request.cookies[CHALLENGE_COOKIE],
        principal.userId,
        request.body.credential,
      );
      reply.clearCookie(CHALLENGE_COOKIE, { path: '/api' });
      const passkey =
        checked === null
          ? null
          : await deps.passkeys.add(
              { ...checked, userId: principal.userId, name: request.body.name.trim() },
              deps.clock.now(),
            );
      if (passkey === null) return reply.code(400).send(REFUSED);
      deps.log.info({ userId: principal.userId, passkeyId: passkey.id }, 'Added a passkey');
      return reply.code(201).send({
        id: passkey.id,
        name: passkey.name,
        works: true,
        host: passkey.host,
        createdAt: passkey.createdAt,
        lastUsedAt: null,
      });
    },
  );

  api.delete(
    '/api/me/passkeys/:id',
    {
      config: mine,
      schema: {
        tags: ['auth'],
        description:
          'Removes one of your passkeys: it no longer signs you in. Sessions it started go on. The device may still list it.',
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = await person(request, reply);
      if (principal === null) return reply;
      if (!(await deps.passkeys.remove(principal.userId, request.params.id))) {
        return reply.code(404).send(fail('passkey_not_found', 'You have no such passkey'));
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/auth/passkey/options',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        description:
          'Starts signing in with a passkey: the options for the browser’s `navigator.credentials.get()`, with a challenge that works once within five minutes and only in this browser. They name no account, so they are the same for everyone. 409 `passkeys_unavailable` where passkeys cannot work.',
        response: {
          200: Options('Options for signing in'),
          409: ErrorBody,
          429: TooManyAttempts,
        },
      },
    },
    async (request, reply) => {
      const at = await where();
      if (typeof at === 'string') return reply.code(409).send(UNAVAILABLE);
      const locked = throttle.check(THROTTLE_ACCOUNT, deps.clientAddress(request));
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const started = await deps.ceremonies.startSignIn(at);
      remember(reply, started.id);
      return { ...started.options };
    },
  );

  api.post(
    '/api/auth/passkey',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        description:
          'Signs in the person whose passkey signed the challenge, with a session like a password sign-in. 400 `passkey_refused` for a passkey the farm does not know or whose answer does not fit; the failures count against the address’s sign-in limit. 403 `user_blocked` for a blocked person, who has proved who they are.',
        body: credential({
          clientDataJSON: Part,
          authenticatorData: Part,
          signature: Part,
          userHandle: Type.Optional(Type.String({ maxLength: 200 })),
        }),
        response: { 200: Me, 400: ErrorBody, 403: ErrorBody, 429: TooManyAttempts },
      },
    },
    async (request, reply) => {
      const address = deps.clientAddress(request);
      const locked = throttle.check(THROTTLE_ACCOUNT, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const checked = await deps.ceremonies.finishSignIn(
        request.cookies[CHALLENGE_COOKIE],
        request.body,
        (credentialId) => deps.passkeys.findByCredential(credentialId),
      );
      reply.clearCookie(CHALLENGE_COOKIE, { path: '/api' });
      const user = checked.ok ? await deps.accounts.getUser(checked.passkey.userId) : null;
      if (!checked.ok || user === null) {
        deps.log.info(
          { reason: checked.ok ? 'no_user' : checked.reason },
          'Refused to sign in with a passkey',
        );
        const verdict = throttle.fail(THROTTLE_ACCOUNT, address);
        if (verdict.locked) return tooManyAttempts(reply, verdict.retryAfterSec);
        return reply.code(400).send(REFUSED);
      }
      throttle.succeed(THROTTLE_ACCOUNT, address);
      if (user.blockedAt !== null) {
        return reply.code(403).send(fail('user_blocked', 'The user is blocked'));
      }
      await deps.passkeys.used(checked.passkey.id, checked.counter, deps.clock.now());
      await startSession(reply, user.id, deps);
      return {
        id: user.id,
        username: user.username,
        roles: user.roles,
        permissions: user.permissions,
        kiosk: null,
        awaitingRoleSince: user.awaitingRoleSince,
      };
    },
  );
}
