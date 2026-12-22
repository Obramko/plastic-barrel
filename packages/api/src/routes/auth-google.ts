import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import {
  type AccountRepository,
  type FarmSecretRepository,
  type IdentityRepository,
  NO_PASSWORD,
} from '@plastic-barrel/db';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import {
  FLOW_TTL_MS,
  type GoogleSignIn,
  type OidcClient,
  type SignInPurpose,
  usernameFromEmail,
  type VouchedAccount,
} from '../auth/google.ts';
import { passkeyHost } from '../auth/passkeys.ts';
import { startSession } from '../auth/sessions.ts';
import type { SignInThrottle } from '../auth/sign-in-throttle.ts';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { GOOGLE_CALLBACK_PATH, googleAddresses } from './google-settings.ts';

/** The cookie that names a flow between start and callback; it holds a random id only. */
export const FLOW_COOKIE = 'pb_google';

/** The provider name of Google in `user_identities`. */
const GOOGLE = 'google';

/** The account name sign-in with Google counts its failures under in the sign-in throttle. */
const THROTTLE_ACCOUNT = 'google:';

/** The farm's Google client, or null while sign-in with Google is not set up. */
interface Setup {
  client: OidcClient;
  publicUrl: string;
  newUsers: boolean;
  domains: string[];
}

const Redirect = Type.Null({ description: 'A redirect; `Location` says where.' });

export function googleAuthRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    identities: IdentityRepository;
    secrets: FarmSecretRepository;
    settings: SettingsService;
    accountChanges: AccountChanges;
    google: GoogleSignIn;
    clock: Clock;
    cookieSecure: boolean;
    signInThrottle: SignInThrottle;
    /** The client's address, through trusted proxies only; the throttle keys on it. */
    clientAddress: (request: FastifyRequest) => string;
    log: FastifyBaseLogger;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['auth'];
  const throttle = deps.signInThrottle;

  async function setup(): Promise<Setup | null> {
    const farm = effectiveSettings(await deps.settings.farm(), {});
    const { redirectUrl } = googleAddresses(farm.publicUrl);
    if (farm.googleClientId === '' || redirectUrl === null) return null;
    const clientSecret = await deps.secrets.get('google_client_secret');
    if (clientSecret === null) return null;
    return {
      client: { clientId: farm.googleClientId, clientSecret, redirectUrl },
      publicUrl: farm.publicUrl,
      newUsers: farm.googleNewUsers === 'on',
      domains: farm.googleDomains === '' ? [] : farm.googleDomains.split(','),
    };
  }

  /** Where the flow cookie is sent: the start and callback routes under the public address. */
  function cookiePath(setup: Setup): string {
    const callback = new URL(setup.client.redirectUrl).pathname;
    return callback.slice(0, callback.length - '/callback'.length);
  }

  function back(reply: FastifyReply, publicUrl: string, path: string) {
    return reply.redirect(`${publicUrl}${path}`, 302);
  }

  api.get(
    '/api/auth/providers',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Which ways of signing in the sign-in page offers besides the password. `google` is true once the Google client ID, its secret and the farm’s public address are all set. `passkeys` is the one address where a passkey can sign someone in, or null where passkeys cannot work.',
        response: {
          200: Type.Object({
            google: Type.Boolean(),
            passkeys: Type.Union([Type.String(), Type.Null()]),
          }),
        },
      },
    },
    async () => {
      const farm = effectiveSettings(await deps.settings.farm(), {});
      const secret = await deps.secrets.updatedAt('google_client_secret');
      const at = passkeyHost(farm.publicUrl);
      return {
        google: farm.googleClientId !== '' && farm.publicUrl !== '' && secret !== null,
        passkeys: typeof at === 'string' ? null : at.origin,
      };
    },
  );

  api.get(
    '/api/auth/google/start',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Sends the browser to Google to sign in (`purpose=sign-in`, the default) or to link a Google account to the person signed in (`purpose=link`, which needs a signed-in session). The flow’s PKCE verifier, state and nonce stay on the server; an HTTP-only cookie names the flow for 10 minutes. While sign-in with Google is not set up, or the address made too many failed attempts, it sends the browser back to the sign-in page with `signIn=failed` or `signIn=throttled`.',
        querystring: Type.Object({
          purpose: Type.Optional(Type.Union([Type.Literal('sign-in'), Type.Literal('link')])),
        }),
        response: { 302: Redirect, 401: ErrorBody },
      },
    },
    async (request, reply) => {
      const purpose: SignInPurpose = request.query.purpose ?? 'sign-in';
      const principal = request.principal;
      let userId: string | null = null;
      if (purpose === 'link') {
        if (principal === null || principal.via !== 'session' || principal.kiosk !== null) {
          return reply
            .code(401)
            .send(fail('authentication_required', 'Sign in before you link a Google account'));
        }
        userId = principal.userId;
      }
      const found = await setup();
      if (found === null) return back(reply, '', '/?signIn=failed');
      const address = deps.clientAddress(request);
      if (throttle.check(THROTTLE_ACCOUNT, address).locked) {
        return back(reply, found.publicUrl, '/?signIn=throttled');
      }
      let flow: { id: string; location: URL };
      try {
        flow = await deps.google.start(found.client, purpose, userId);
      } catch (error) {
        deps.log.warn({ err: error }, 'Could not start signing in with Google');
        return back(
          reply,
          found.publicUrl,
          purpose === 'link' ? '/account?google=failed' : '/?signIn=failed',
        );
      }
      reply.setCookie(FLOW_COOKIE, flow.id, {
        httpOnly: true,
        sameSite: 'lax',
        secure: deps.cookieSecure,
        path: cookiePath(found),
        maxAge: FLOW_TTL_MS / 1000,
      });
      return reply.redirect(flow.location.href, 302);
    },
  );

  api.get(
    GOOGLE_CALLBACK_PATH,
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'Where Google sends the browser back. Signing in: a linked account’s user gets a session like a password sign-in and goes to `/`; an account linked to nobody gets a new user without roles when new users are allowed, its address is verified and its Workspace domain is listed, else goes back with `/?signIn=not_linked&email=…`. A blocked user goes back with `/?signIn=blocked`. Linking: `/account?google=linked`, or `/account?google=taken` when another user holds the account (with `&user=` naming them to a person with `users.manage`). Any failure (no flow cookie, a wrong state, a used or expired code, a wrong nonce) gives `/?signIn=failed` or `/account?google=failed`; failures count against the address’s sign-in limit, and a locked address gets `/?signIn=throttled`.',
        querystring: Type.Object({
          code: Type.Optional(Type.String({ description: 'The code Google sent.' })),
          state: Type.Optional(Type.String({ description: 'The state the farm sent to Google.' })),
          error: Type.Optional(
            Type.String({ description: 'Why Google sent the person back without a code.' }),
          ),
        }),
        response: { 302: Redirect },
      },
    },
    async (request, reply) => {
      const flowId = request.cookies[FLOW_COOKIE];
      const found = await setup();
      const publicUrl = found?.publicUrl ?? '';
      if (found !== null) reply.clearCookie(FLOW_COOKIE, { path: cookiePath(found) });
      const address = deps.clientAddress(request);
      if (throttle.check(THROTTLE_ACCOUNT, address).locked) {
        return back(reply, publicUrl, '/?signIn=throttled');
      }
      const failed = (purpose: SignInPurpose | null) => {
        throttle.fail(THROTTLE_ACCOUNT, address);
        return back(
          reply,
          publicUrl,
          purpose === 'link' ? '/account?google=failed' : '/?signIn=failed',
        );
      };
      if (found === null) return failed(null);
      const query = request.url.slice(request.url.indexOf('?') + 1);
      const outcome = await deps.google.finish(
        flowId,
        found.client,
        request.url.includes('?') ? query : '',
      );
      if (!outcome.ok) {
        deps.log.info({ reason: outcome.reason }, 'Signing in with Google did not finish');
        return failed(outcome.purpose);
      }
      if (outcome.purpose === 'link') {
        const principal = request.principal;
        if (
          principal === null ||
          principal.via !== 'session' ||
          principal.userId !== outcome.userId
        ) {
          return failed('link');
        }
        if (outcome.account.email === null) return failed('link');
        throttle.succeed(THROTTLE_ACCOUNT, address);
        const result = await deps.identities.link({
          ...identityOf(outcome.account, outcome.account.email),
          userId: principal.userId,
          now: deps.clock.now(),
        });
        if (result === 'taken') {
          const holder = principal.permissions.has('users.manage')
            ? await heldBy(outcome.account.sub)
            : null;
          const named = holder === null ? '' : `&user=${encodeURIComponent(holder)}`;
          return back(reply, publicUrl, `/account?google=taken${named}`);
        }
        deps.accountChanges.emit();
        return back(reply, publicUrl, '/account?google=linked');
      }
      return signIn(reply, found, outcome.account, address);
    },
  );

  async function heldBy(subject: string): Promise<string | null> {
    const identity = await deps.identities.find(GOOGLE, subject);
    if (identity === null) return null;
    return (await deps.accounts.getUser(identity.userId))?.username ?? null;
  }

  async function signIn(
    reply: FastifyReply,
    found: Setup,
    account: VouchedAccount,
    address: string,
  ) {
    const linked = await deps.identities.find(GOOGLE, account.sub);
    if (linked !== null) {
      throttle.succeed(THROTTLE_ACCOUNT, address);
      if ((await deps.accounts.getUser(linked.userId))?.blockedAt != null) {
        return back(reply, found.publicUrl, '/?signIn=blocked');
      }
      if (account.email !== null && account.email !== linked.email) {
        await deps.identities.link({
          ...identityOf(account, account.email),
          userId: linked.userId,
          now: deps.clock.now(),
        });
      }
      await startSession(reply, linked.userId, deps);
      return back(reply, found.publicUrl, '/');
    }
    if (account.email === null) {
      throttle.fail(THROTTLE_ACCOUNT, address);
      return back(reply, found.publicUrl, '/?signIn=failed');
    }
    const qualifies =
      found.newUsers &&
      account.emailVerified &&
      account.hd !== null &&
      found.domains.includes(account.hd.toLowerCase());
    if (qualifies) {
      const created = await deps.identities.signUp({
        ...identityOf(account, account.email),
        username: usernameFromEmail(account.email),
        now: deps.clock.now(),
      });
      if (created !== 'taken') {
        throttle.succeed(THROTTLE_ACCOUNT, address);
        deps.accountChanges.emit();
        await startSession(reply, created.id, deps);
        return back(reply, found.publicUrl, '/');
      }
    }
    // Proving an account the farm does not know is not a sign-in either.
    throttle.fail(THROTTLE_ACCOUNT, address);
    return back(
      reply,
      found.publicUrl,
      `/?signIn=not_linked&email=${encodeURIComponent(account.email)}`,
    );
  }

  const Identity = Type.Object({
    provider: Type.String({ description: 'Who vouches for the account: `google`.' }),
    email: Type.String({ description: 'The account’s address when it was last used.' }),
    createdAt: DateTime,
  });

  api.get(
    '/api/me/identities',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'How you sign in: whether your account has a password, and the outside accounts, such as a Google account, linked to it.',
        response: {
          200: Type.Object({
            password: Type.Boolean({
              description:
                'Whether the account has a password. A user that signing in with Google created has none until they set one (`POST /api/auth/password` without `currentPassword`).',
            }),
            identities: Type.Array(Identity),
          }),
        },
      },
    },
    async (request) => {
      const userId = request.principal?.userId ?? '';
      return {
        password: await hasPassword(request.principal?.username ?? '', userId),
        identities: (await deps.identities.listByUser(userId)).map((identity) => ({
          provider: identity.provider,
          email: identity.email,
          createdAt: identity.createdAt,
        })),
      };
    },
  );

  api.delete(
    '/api/me/identities/google',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Unlinks your Google account; no password is asked. Refused with 409 `password_required` while the account has no password, since nothing would be left to sign in with, and 404 `identity_not_linked` when no Google account is linked. Needs a signed-in session.',
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const principal = request.principal;
      if (principal?.via !== 'session') {
        return reply
          .code(403)
          .send(fail('session_required', 'Unlink Google from a signed-in session'));
      }
      if (!(await hasPassword(principal.username, principal.userId))) {
        return reply
          .code(409)
          .send(
            fail(
              'password_required',
              'Set a password before you unlink Google, or you cannot sign in',
            ),
          );
      }
      if (!(await deps.identities.unlink(principal.userId, GOOGLE))) {
        return reply.code(404).send(fail('identity_not_linked', 'No Google account is linked'));
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );

  async function hasPassword(username: string, userId: string): Promise<boolean> {
    const user = await deps.accounts.findUserByUsername(username);
    return user !== null && user.id === userId && user.passwordHash !== NO_PASSWORD;
  }
}

function identityOf(account: VouchedAccount, email: string) {
  return { provider: GOOGLE, subject: account.sub, email, domain: account.hd };
}
