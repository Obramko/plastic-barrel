import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { type Clock, effectiveSettings } from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelRepository,
  KioskRepository,
  PasswordResetRepository,
} from '@plastic-barrel/db';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import {
  CHAT_LINK_MS,
  ChatLinkLimit,
  HANDED_LINK_MS,
  makeResetLink,
} from '../auth/password-reset.ts';
import { hashPassword } from '../auth/passwords.ts';
import type { SignInThrottle } from '../auth/sign-in-throttle.ts';
import { hashToken } from '../auth/tokens.ts';
import { fail, TooManyAttempts } from '../errors.ts';
import { DateTime, ErrorBody, IdParams, NewPassword } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { tooManyAttempts } from './auth.ts';
import { ChatParams, linkedChatUser } from './chat-person.ts';

/** The account name reset links count their failures under in the sign-in throttle. */
const THROTTLE_ACCOUNT = 'password-reset:';

const Token = Type.String({ minLength: 1, maxLength: 200 });

const INVALID = fail('invalid_reset_link', 'The link is wrong, was used or ran out');

/** Setting a new password without the old one, through a one-time link (accounts spec 4). */
export function passwordResetRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    accountChanges: AccountChanges;
    channels: ChannelRepository;
    kiosks: KioskRepository;
    passwordResets: PasswordResetRepository;
    settings: SettingsService;
    signInThrottle: SignInThrottle;
    clock: Clock;
    /** The client's address, through trusted proxies only; the throttle keys on it. */
    clientAddress: (request: FastifyRequest) => string;
    log: FastifyBaseLogger;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const throttle = deps.signInThrottle;
  const chatLimit = new ChatLinkLimit(deps.clock);
  const publicUrl = async () =>
    effectiveSettings(await deps.settings.farm(), {}).publicUrl.replace(/\/+$/, '');

  /** Counts a wrong link against the address, as a wrong password is counted, and refuses it. */
  function refuse(reply: FastifyReply, address: string) {
    const verdict = throttle.fail(THROTTLE_ACCOUNT, address);
    if (verdict.locked) return tooManyAttempts(reply, verdict.retryAfterSec);
    return reply.code(400).send(INVALID);
  }

  api.post(
    '/api/auth/password-reset/check',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        description:
          'Whose password a reset link sets, without using the link. 400 `invalid_reset_link` when the link is unknown, was used, ran out or belongs to a blocked user; the failures count against the address’s sign-in limit.',
        body: Type.Object({ token: Token }),
        response: {
          200: Type.Object({ username: Type.String(), expiresAt: DateTime }),
          400: ErrorBody,
          429: TooManyAttempts,
        },
      },
    },
    async (request, reply) => {
      const address = deps.clientAddress(request);
      const locked = throttle.check(THROTTLE_ACCOUNT, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const link = await deps.passwordResets.find(hashToken(request.body.token), deps.clock.now());
      if (link === null) return refuse(reply, address);
      return { username: link.username, expiresAt: link.expiresAt };
    },
  );

  api.post(
    '/api/auth/password-reset',
    {
      config: { permission: null },
      schema: {
        tags: ['auth'],
        description:
          'Sets a new password with a reset link, which works once. Ends all of the user’s sessions and keeps their API tokens. It signs nobody in. 400 `invalid_reset_link` as for the check.',
        body: Type.Object({ token: Token, newPassword: NewPassword }),
        response: { 204: Type.Null(), 400: ErrorBody, 429: TooManyAttempts },
      },
    },
    async (request, reply) => {
      const address = deps.clientAddress(request);
      const locked = throttle.check(THROTTLE_ACCOUNT, address);
      if (locked.locked) return tooManyAttempts(reply, locked.retryAfterSec);
      const token = hashToken(request.body.token);
      // Looked up first, so a wrong link never costs the server a password hash.
      if ((await deps.passwordResets.find(token, deps.clock.now())) === null) {
        return refuse(reply, address);
      }
      const password = await hashPassword(request.body.newPassword);
      const user = await deps.passwordResets.use(token, password, deps.clock.now());
      if (user === null) return refuse(reply, address);
      throttle.succeed(THROTTLE_ACCOUNT, address);
      // Whoever forgot the password has likely locked themselves out by guessing.
      throttle.succeed(user.username, address);
      deps.accountChanges.emit();
      deps.log.info({ userId: user.userId }, 'A password was set through a reset link');
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/users/:id/password-reset',
    {
      config: { permission: 'users.manage' },
      schema: {
        tags: ['users'],
        description:
          'Makes a one-time link that lets the user set a new password, good for an hour; their earlier link stops working. The link is in this answer only. `url` is null while the farm has no public address: put the address people open the farm at in front of `path`. 400 `user_blocked` for a blocked user, 404 `user_not_found` for a kiosk.',
        params: IdParams,
        response: {
          201: Type.Object({
            path: Type.String(),
            url: Type.Union([Type.String(), Type.Null()]),
            expiresAt: DateTime,
          }),
          400: ErrorBody,
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const user = await deps.accounts.getUser(request.params.id);
      if (user === null || (await deps.kiosks.findByUser(user.id)) !== null) {
        return reply.code(404).send(fail('user_not_found', 'No such user'));
      }
      if (user.blockedAt !== null) {
        return reply.code(400).send(fail('user_blocked', 'The user is blocked'));
      }
      const link = await makeResetLink(deps, user.id, HANDED_LINK_MS);
      deps.log.info(
        { userId: user.id, by: request.principal?.userId },
        'Made a password reset link for a user',
      );
      const base = await publicUrl();
      return reply.code(201).send({
        path: link.path,
        url: base === '' ? null : `${base}${link.path}`,
        expiresAt: link.expiresAt,
      });
    },
  );

  api.post(
    '/api/channel-links/:channel/:address/password-reset',
    {
      config: { permission: 'passwords.reset' },
      schema: {
        tags: ['channels'],
        description:
          'A channel extension asks for a one-time link that lets the person of a linked private chat set a new password, good for 15 minutes; send it to that chat only. 404 `link_not_found` for a chat that is not a linked private chat (a group is not one person), 409 `public_url_missing` while the farm has no public address, 429 after three links in an hour for one person.',
        params: ChatParams,
        response: {
          201: Type.Object({ url: Type.String(), expiresAt: DateTime }),
          404: ErrorBody,
          409: ErrorBody,
          429: TooManyAttempts,
        },
      },
    },
    async (request, reply) => {
      const user = await linkedChatUser(deps, request.params, reply, null);
      if (user === null) return reply;
      const base = await publicUrl();
      if (base === '') {
        return reply
          .code(409)
          .send(fail('public_url_missing', 'The farm has no public address for the link'));
      }
      const wait = chatLimit.take(user.userId);
      if (wait !== null) return tooManyAttempts(reply, wait);
      const link = await makeResetLink(deps, user.userId, CHAT_LINK_MS);
      deps.log.info(
        { userId: user.userId, channel: request.params.channel },
        'Made a password reset link for a linked chat',
      );
      return reply.code(201).send({ url: `${base}${link.path}`, expiresAt: link.expiresAt });
    },
  );
}
