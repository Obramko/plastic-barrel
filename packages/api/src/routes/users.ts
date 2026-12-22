import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type AccountRepository,
  AccountRuleError,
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
    identities: IdentityRepository;
    accountChanges: AccountChanges;
    /** Called after a rename with the name the user had. */
    renamed: (before: { id: string; username: string }) => Promise<void>;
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
}
