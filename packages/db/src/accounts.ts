import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';

export interface UserRecord {
  id: string;
  username: string;
  roles: string[];
  permissions: string[];
  createdAt: Date;
}

export interface RoleRecord {
  name: string;
  permissions: string[];
  builtin: boolean;
}

export interface TokenRecord {
  id: string;
  userId: string;
  name: string;
  permissions: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The role that can always manage users and roles; someone must hold it (spec 6.2). */
export const ADMIN_ROLE = 'admin';
const ADMIN_REQUIRED_PERMISSIONS = ['roles.manage', 'users.manage'];

/** Why a change to users or roles was refused. */
export type AccountRuleCode = 'admin_role_permissions' | 'last_admin' | 'builtin_role';

/** A change that would lock everyone out of user and role management, or delete a built-in role. */
export class AccountRuleError extends Error {
  readonly code: AccountRuleCode;

  constructor(code: AccountRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Users, roles, sessions and API tokens (spec 6). Secrets are stored as hashes only. */
export class AccountRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async createUser(username: string, passwordHash: string, roles: string[]): Promise<UserRecord> {
    const user = await this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('users')
        .values({ username, password_hash: passwordHash })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      if (roles.length > 0) {
        await trx
          .insertInto('user_roles')
          .values(roles.map((role) => ({ user_id: row.id, role })))
          .execute();
      }
      return row;
    });
    return (await this.getUser(user.id)) as UserRecord;
  }

  async getUser(id: string): Promise<UserRecord | null> {
    const row = await this.#db
      .selectFrom('users')
      .select(['id', 'username', 'created_at'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    const roles = await this.#db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.name', 'user_roles.role')
      .select(['roles.name', 'roles.permissions'])
      .where('user_roles.user_id', '=', id)
      .orderBy('roles.name')
      .execute();
    const permissions = [...new Set(roles.flatMap((role) => role.permissions))].sort();
    return {
      id: row.id,
      username: row.username,
      roles: roles.map((role) => role.name),
      permissions,
      createdAt: row.created_at,
    };
  }

  async findUserByUsername(username: string): Promise<{ id: string; passwordHash: string } | null> {
    const row = await this.#db
      .selectFrom('users')
      .select(['id', 'password_hash'])
      .where('username', '=', username)
      .executeTakeFirst();
    return row === undefined ? null : { id: row.id, passwordHash: row.password_hash };
  }

  async listUsers(): Promise<UserRecord[]> {
    const rows = await this.#db.selectFrom('users').select('id').orderBy('username').execute();
    const users = await Promise.all(rows.map((row) => this.getUser(row.id)));
    return users.filter((user): user is UserRecord => user !== null);
  }

  async setUserRoles(userId: string, roles: string[]): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      if (!roles.includes(ADMIN_ROLE)) await assertNotLastAdmin(trx, userId);
      await trx.deleteFrom('user_roles').where('user_id', '=', userId).execute();
      if (roles.length > 0) {
        await trx
          .insertInto('user_roles')
          .values(roles.map((role) => ({ user_id: userId, role })))
          .execute();
      }
    });
  }

  async setPassword(userId: string, passwordHash: string): Promise<void> {
    await this.#db
      .updateTable('users')
      .set({ password_hash: passwordHash })
      .where('id', '=', userId)
      .execute();
  }

  async deleteUser(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await assertNotLastAdmin(trx, id);
      await trx.deleteFrom('users').where('id', '=', id).execute();
    });
  }

  async countUsers(): Promise<number> {
    const row = await this.#db
      .selectFrom('users')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  async listRoles(): Promise<RoleRecord[]> {
    const rows = await this.#db.selectFrom('roles').selectAll().orderBy('name').execute();
    return rows.map((row) => ({
      name: row.name,
      permissions: [...row.permissions].sort(),
      builtin: row.builtin,
    }));
  }

  async upsertRole(name: string, permissions: string[]): Promise<RoleRecord> {
    const missing = ADMIN_REQUIRED_PERMISSIONS.filter((p) => !permissions.includes(p));
    if (name === ADMIN_ROLE && missing.length > 0) {
      throw new AccountRuleError(
        'admin_role_permissions',
        `The ${ADMIN_ROLE} role must keep ${missing.join(', ')}`,
      );
    }
    const row = await this.#db
      .insertInto('roles')
      .values({ name, permissions })
      .onConflict((oc) => oc.column('name').doUpdateSet({ permissions }))
      .returningAll()
      .executeTakeFirstOrThrow();
    return { name: row.name, permissions: [...row.permissions].sort(), builtin: row.builtin };
  }

  async deleteRole(name: string): Promise<void> {
    const role = await this.#db
      .selectFrom('roles')
      .select('builtin')
      .where('name', '=', name)
      .executeTakeFirst();
    if (role?.builtin) {
      throw new AccountRuleError('builtin_role', `Role ${name} is built-in and cannot be deleted`);
    }
    await this.#db.deleteFrom('roles').where('name', '=', name).execute();
  }

  async createSession(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.#db
      .insertInto('sessions')
      .values({ id: tokenHash, user_id: userId, expires_at: expiresAt })
      .execute();
  }

  async findSession(tokenHash: string, now: Date): Promise<{ userId: string } | null> {
    const row = await this.#db
      .selectFrom('sessions')
      .select('user_id')
      .where('id', '=', tokenHash)
      .where('expires_at', '>', now)
      .executeTakeFirst();
    return row === undefined ? null : { userId: row.user_id };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.#db.deleteFrom('sessions').where('id', '=', tokenHash).execute();
  }

  async createToken(
    userId: string,
    name: string,
    tokenHash: string,
    permissions: string[],
    now: Date,
  ): Promise<TokenRecord> {
    const row = await this.#db
      .insertInto('api_tokens')
      .values({ user_id: userId, name, token_hash: tokenHash, permissions, created_at: now })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toToken(row);
  }

  async findToken(tokenHash: string): Promise<TokenRecord | null> {
    const row = await this.#db
      .selectFrom('api_tokens')
      .selectAll()
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    return row === undefined ? null : toToken(row);
  }

  async touchToken(id: string, now: Date): Promise<void> {
    await this.#db
      .updateTable('api_tokens')
      .set({ last_used_at: now })
      .where('id', '=', id)
      .execute();
  }

  async listTokens(userId: string): Promise<TokenRecord[]> {
    const rows = await this.#db
      .selectFrom('api_tokens')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    return rows.map(toToken);
  }

  async deleteToken(userId: string, id: string): Promise<void> {
    await this.#db
      .deleteFrom('api_tokens')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .execute();
  }
}

function toToken(row: {
  id: string;
  user_id: string;
  name: string;
  permissions: string[];
  created_at: Date;
  last_used_at: Date | null;
}): TokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    permissions: [...row.permissions].sort(),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

/**
 * Throws when `userId` is the only holder of the admin role. Locks the admin role row first, so two
 * concurrent changes cannot each see the other admin and both go through.
 */
async function assertNotLastAdmin(trx: Transaction<Database>, userId: string): Promise<void> {
  await trx.selectFrom('roles').select('name').where('name', '=', ADMIN_ROLE).forUpdate().execute();
  const holders = await trx
    .selectFrom('user_roles')
    .select('user_id')
    .where('role', '=', ADMIN_ROLE)
    .execute();
  if (holders.length === 1 && holders[0]?.user_id === userId) {
    throw new AccountRuleError(
      'last_admin',
      `Cannot remove the last user with the ${ADMIN_ROLE} role`,
    );
  }
}
