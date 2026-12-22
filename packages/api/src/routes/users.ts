import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Clock } from '@plastic-barrel/core';
import {
  type AccountRepository,
  AccountRuleError,
  type ChannelRepository,
  type IdentityRepository,
  type KioskRepository,
  type UserRecord,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { hashPassword } from '../auth/passwords.ts';
import { fail } from '../errors.ts';
import { ErrorBody, IdParams, NewPassword, RoleNames, User, Username } from '../schemas.ts';

const config = { permission: 'users.manage' as const };

export function userRoutes(
  app: FastifyInstance,
  deps: {
    accounts: AccountRepository;
    kiosks: KioskRepository;
    channels: Pick<ChannelRepository, 'listLinksForUser'>;
    clock: Clock;
    identities: IdentityRepository;
    accountChanges: AccountChanges;
    /** Called after a rename with the name the user had. */
    renamed: (before: { id: string; username: string }) => Promise<void>;
    /** Called after a user was blocked or unblocked. */
    blockChanged: (user: { id: string; blocked: boolean }) => Promise<void>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  /** Users as the Access tab shows them, with the address of their linked Google account. */
  async function shown(users: UserRecord[]) {
    const emails = await deps.identities.emailsByUser('google');
    return users.map((user) => ({ ...user, googleEmail: emails.get(user.id) ?? null }));
  }
  const showOne = async (user: UserRecord) =>
    (await shown([user]))[0] as UserRecord & {
      googleEmail: string | null;
    };
  /** A person, not a kiosk: kiosks are changed on the Kiosks tab only, so they never get a password. */
  const isPerson = async (id: string) =>
    (await deps.accounts.getUser(id)) !== null && (await deps.kiosks.findByUser(id)) === null;

  api.get(
    '/api/users',
    { config, schema: { tags: ['users'], response: { 200: Type.Array(User) } } },
    async () => shown(await deps.accounts.listUsers()),
  );

  api.post(
    '/api/users',
    {
      config,
      schema: {
        tags: ['users'],
        body: Type.Object({
          username: Username,
          password: NewPassword,
          roles: RoleNames,
        }),
        response: { 201: User, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const known = new Set((await deps.accounts.listRoles()).map((role) => role.name));
      const unknown = request.body.roles.filter((role) => !known.has(role));
      if (unknown.length > 0)
        return reply.code(400).send(fail('unknown_roles', `Unknown roles: ${unknown.join(', ')}`));
      if ((await deps.accounts.findUserByUsername(request.body.username)) !== null) {
        return reply.code(400).send(fail('name_taken', 'Username already taken'));
      }
      const user = await deps.accounts.createUser(
        request.body.username,
        await hashPassword(request.body.password),
        request.body.roles,
      );
      return reply.code(201).send(await showOne(user));
    },
  );

  api.patch(
    '/api/users/:id',
    {
      config,
      schema: {
        tags: ['users'],
        params: IdParams,
        body: Type.Object({
          username: Type.Optional(Username),
          password: Type.Optional(NewPassword),
          roles: Type.Optional(RoleNames),
        }),
        response: { 200: User, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await isPerson(request.params.id))) {
        return reply.code(404).send(fail('user_not_found', 'No such user'));
      }
      const before = await deps.accounts.getUser(request.params.id);
      if (before === null) return reply.code(404).send(fail('user_not_found', 'No such user'));
      const username = request.body.username?.trim() ?? before.username;
      if (username === '') {
        return reply.code(400).send(fail('invalid_request', 'A username cannot be empty'));
      }
      const renamed = username !== before.username;
      // Checked before anything is written, so a taken name leaves the roles as they were too.
      if (renamed && (await deps.accounts.findUserByUsername(username)) !== null) {
        return reply.code(400).send(fail('name_taken', 'Username already taken'));
      }
      if (request.body.roles !== undefined) {
        const known = new Set((await deps.accounts.listRoles()).map((role) => role.name));
        const unknown = request.body.roles.filter((role) => !known.has(role));
        if (unknown.length > 0)
          return reply
            .code(400)
            .send(fail('unknown_roles', `Unknown roles: ${unknown.join(', ')}`));
        try {
          await deps.accounts.setUserRoles(request.params.id, request.body.roles);
        } catch (error) {
          if (error instanceof AccountRuleError)
            return reply.code(400).send(fail(error.code, error.message));
          throw error;
        }
      }
      if (renamed) {
        try {
          await deps.accounts.renameUser(before.id, username);
        } catch (error) {
          if (error instanceof AccountRuleError)
            return reply.code(400).send(fail(error.code, error.message));
          throw error;
        }
        await deps.renamed({ id: before.id, username: before.username });
      }
      if (request.body.password !== undefined) {
        await deps.accounts.setPassword(
          request.params.id,
          await hashPassword(request.body.password),
        );
      }
      deps.accountChanges.emit();
      const updated = await deps.accounts.getUser(request.params.id);
      if (updated === null) return reply.code(404).send(fail('user_not_found', 'No such user'));
      return showOne(updated);
    },
  );

  api.delete(
    '/api/users/:id',
    {
      config,
      schema: {
        tags: ['users'],
        params: IdParams,
        response: { 204: Type.Null(), 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.kiosks.findByUser(request.params.id)) !== null) {
        return reply.code(404).send(fail('user_not_found', 'No such user'));
      }
      if (request.principal?.userId === request.params.id) {
        return reply.code(400).send(fail('cannot_delete_self', 'You cannot delete yourself'));
      }
      try {
        await deps.accounts.deleteUser(request.params.id);
      } catch (error) {
        if (error instanceof AccountRuleError)
          return reply.code(400).send(fail(error.code, error.message));
        throw error;
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );

  const noUser = fail('user_not_found', 'No such user');

  api.get(
    '/api/users/:id/access',
    {
      config,
      schema: {
        tags: ['users'],
        description:
          'What stops working, or needs a look, when the user is blocked: the names of their API tokens, which a bot or another extension may run on, and the group chats they linked, which keep working and which only the messenger can take them out of. 404 `user_not_found` for a kiosk.',
        params: IdParams,
        response: {
          200: Type.Object({
            tokens: Type.Array(Type.String(), { description: 'Names of their API tokens.' }),
            groupChats: Type.Array(
              Type.Object({
                channel: Type.String(),
                title: Type.Union([Type.String(), Type.Null()], {
                  description: 'The chat’s name when it was linked; null when it had none.',
                }),
              }),
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await isPerson(id))) return reply.code(404).send(noUser);
      const links = await deps.channels.listLinksForUser(id);
      return {
        tokens: (await deps.accounts.listTokens(id)).map((token) => token.name),
        groupChats: links
          .filter((link) => link.chatKind === 'group')
          .map(({ channel, title }) => ({ channel, title })),
      };
    },
  );

  const blockAnswers = { 200: User, 400: ErrorBody, 404: ErrorBody };

  api.post(
    '/api/users/:id/block',
    {
      config,
      schema: {
        tags: ['users'],
        description:
          'Blocks a user: they cannot sign in by any way, their sessions end and their API tokens, slicer addresses, private chats with a bot and push on their devices stop at once. Their roles, schedule, chats and history stay, and `POST /api/users/{id}/unblock` gives everything back except the sessions and push. A group chat they linked keeps working. Blocking someone blocked already changes nothing. 400 `cannot_block_self`, and 400 `last_admin` for the last admin who is not blocked; 404 `user_not_found` for a kiosk.',
        params: IdParams,
        response: blockAnswers,
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await isPerson(id))) return reply.code(404).send(noUser);
      const by = request.principal?.userId ?? '';
      if (by === id) {
        return reply.code(400).send(fail('cannot_block_self', 'You cannot block yourself'));
      }
      try {
        await deps.accounts.blockUser(id, by, deps.clock.now());
      } catch (error) {
        if (error instanceof AccountRuleError)
          return reply.code(400).send(fail(error.code, error.message));
        throw error;
      }
      deps.accountChanges.emit();
      await deps.blockChanged({ id, blocked: true });
      const user = await deps.accounts.getUser(id);
      return user === null ? reply.code(404).send(noUser) : showOne(user);
    },
  );

  api.post(
    '/api/users/:id/unblock',
    {
      config,
      schema: {
        tags: ['users'],
        description:
          'Ends the block of a user. They sign in again, and their API tokens, slicer addresses and chats work as before. Unblocking someone who is not blocked changes nothing. 404 `user_not_found` for a kiosk.',
        params: IdParams,
        response: blockAnswers,
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await isPerson(id))) return reply.code(404).send(noUser);
      await deps.accounts.unblockUser(id);
      deps.accountChanges.emit();
      await deps.blockChanged({ id, blocked: false });
      const user = await deps.accounts.getUser(id);
      return user === null ? reply.code(404).send(noUser) : showOne(user);
    },
  );
}
