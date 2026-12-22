import {
  type BuiltinRole,
  type DeliveryRecord,
  isRoleName,
  LANGUAGES,
  type Labels,
  planDelivery,
  withIncludedViews,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';

export interface UserRecord {
  id: string;
  username: string;
  roles: string[];
  permissions: string[];
  createdAt: Date;
  /** When signing in with an outside account created the user, while they have no role yet. */
  awaitingRoleSince: Date | null;
  /** When someone blocked the user, who then has no permissions; null while they are not blocked. */
  blockedAt: Date | null;
}

/**
 * The stored hash of an account without a password, such as a kiosk or a user that signing in with
 * Google created: no password matches it, so the account cannot sign in by password.
 */
export const NO_PASSWORD = '!';

export interface RoleRecord {
  name: string;
  /** For an admin role, every permission the farm knows. */
  permissions: string[];
  /** Stored labels only; built-in defaults are added where the role is shown. */
  labels: Labels;
  isAdmin: boolean;
  /** Every holder, kiosk accounts included. */
  userCount: number;
}

export interface TokenRecord {
  id: string;
  userId: string;
  name: string;
  permissions: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** Why a change to users or roles was refused. */
export type AccountRuleCode =
  | 'last_admin'
  | 'admin_role_protected'
  | 'name_taken'
  | 'unknown_permissions'
  | 'invalid_role'
  | 'role_not_found';

/** A change that would lock everyone out of user and role management, or a malformed role. */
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
  readonly #knownPermissions: () => readonly string[];

  /**
   * `knownPermissions` lists every permission the farm knows right now; a holder of an admin role
   * gets all of them (built-in roles design, section 3).
   */
  constructor(db: Kysely<Database>, knownPermissions: () => readonly string[]) {
    this.#db = db;
    this.#knownPermissions = knownPermissions;
  }

  /** The permissions a holder of these roles has, with the views they include (spec 6.2c). */
  #permissionsOf(roles: { permissions: string[]; is_admin: boolean }[]): string[] {
    if (roles.some((role) => role.is_admin)) return [...this.#knownPermissions()].sort();
    return withIncludedViews(roles.flatMap((role) => role.permissions));
  }

  /** The permissions a role stores, every known one for the admin role. */
  #storedPermissionsOf(role: { permissions: string[]; is_admin: boolean }): string[] {
    if (role.is_admin) return [...this.#knownPermissions()].sort();
    return [...new Set(role.permissions)].sort();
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
      .select(['id', 'username', 'created_at', 'awaiting_role_since', 'blocked_at'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    const roles = await this.#rolesOf(id);
    return {
      id: row.id,
      username: row.username,
      roles: roles.map((role) => role.name),
      permissions: row.blocked_at === null ? this.#permissionsOf(roles) : [],
      createdAt: row.created_at,
      awaitingRoleSince: row.awaiting_role_since,
      blockedAt: row.blocked_at,
    };
  }

  /**
   * What the user's roles give, blocked or not. Only a group chat goes by it: it keeps working when
   * the person who linked it is blocked (accounts spec 3.3).
   */
  async rolePermissions(id: string): Promise<string[]> {
    return this.#permissionsOf(await this.#rolesOf(id));
  }

  #rolesOf(userId: string) {
    return this.#db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.name', 'user_roles.role')
      .select(['roles.name', 'roles.permissions', 'roles.is_admin'])
      .where('user_roles.user_id', '=', userId)
      .orderBy('roles.name')
      .execute();
  }

  async findUserByUsername(
    username: string,
  ): Promise<{ id: string; passwordHash: string; blocked: boolean } | null> {
    const row = await this.#db
      .selectFrom('users')
      .select(['id', 'password_hash', 'blocked_at'])
      .where('username', '=', username)
      .executeTakeFirst();
    return row === undefined
      ? null
      : { id: row.id, passwordHash: row.password_hash, blocked: row.blocked_at !== null };
  }

  /** The people: every user but kiosks, which the Kiosks tab manages (kiosk design, section 1). */
  async listUsers(): Promise<UserRecord[]> {
    const rows = await this.#db
      .selectFrom('users')
      .select('id')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('kiosks').select('user_id').whereRef('kiosks.user_id', '=', 'users.id'),
          ),
        ),
      )
      .orderBy('username')
      .execute();
    const users = await Promise.all(rows.map((row) => this.getUser(row.id)));
    return users.filter((user): user is UserRecord => user !== null);
  }

  /** Gives the user these roles in place of theirs; any role ends their wait for one. */
  async setUserRoles(userId: string, roles: string[]): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const admin =
        roles.length > 0 &&
        (await trx
          .selectFrom('roles')
          .select('name')
          .where('name', 'in', roles)
          .where('is_admin', '=', true)
          .executeTakeFirst()) !== undefined;
      if (!admin) await assertNotLastAdmin(trx, userId);
      await trx.deleteFrom('user_roles').where('user_id', '=', userId).execute();
      if (roles.length > 0) {
        await trx
          .insertInto('user_roles')
          .values(roles.map((role) => ({ user_id: userId, role })))
          .execute();
        await trx
          .updateTable('users')
          .set({ awaiting_role_since: null })
          .where('id', '=', userId)
          .execute();
      }
    });
  }

  /**
   * Gives the user another username. Everything of theirs is stored by id, so it all stays theirs.
   * Throws `name_taken` when another user has the name; the unique index decides between two at once.
   */
  async renameUser(userId: string, username: string): Promise<void> {
    try {
      await this.#db.updateTable('users').set({ username }).where('id', '=', userId).execute();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AccountRuleError('name_taken', 'Username already taken');
      }
      throw error;
    }
  }

  /** Sets the password; a reset link made for the old one stops working. */
  async setPassword(userId: string, passwordHash: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await trx
        .updateTable('users')
        .set({ password_hash: passwordHash })
        .where('id', '=', userId)
        .execute();
      await trx.deleteFrom('password_resets').where('user_id', '=', userId).execute();
    });
  }

  async deleteUser(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await assertNotLastAdmin(trx, id);
      await trx.deleteFrom('users').where('id', '=', id).execute();
    });
  }

  /**
   * Blocks the user: ends their sessions, the codes they made to link a chat and their password
   * reset link. Everything else of theirs stays for `unblockUser`. A user blocked already keeps the time and the person of the
   * first block. Throws `last_admin` for the only admin who is not blocked.
   */
  async blockUser(id: string, byId: string, now: Date): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await assertNotLastAdmin(trx, id);
      await trx
        .updateTable('users')
        .set({ blocked_at: now, blocked_by_id: byId })
        .where('id', '=', id)
        .where('blocked_at', 'is', null)
        .execute();
      await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
      await trx.deleteFrom('channel_link_codes').where('user_id', '=', id).execute();
      await trx.deleteFrom('password_resets').where('user_id', '=', id).execute();
    });
  }

  async unblockUser(id: string): Promise<void> {
    await this.#db
      .updateTable('users')
      .set({ blocked_at: null, blocked_by_id: null })
      .where('id', '=', id)
      .execute();
  }

  async countUsers(): Promise<number> {
    const row = await this.#db
      .selectFrom('users')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  async listRoles(): Promise<RoleRecord[]> {
    const rows = await this.#selectRoles(this.#db).orderBy('name').execute();
    return rows.map((row) => this.#toRole(row));
  }

  /**
   * Creates a role. The machine name must be in the `isRoleName` format and free, and the role needs
   * at least one label. Every permission must be one the farm knows.
   */
  async createRole(
    name: string,
    role: { labels: Labels; permissions?: string[] | undefined },
  ): Promise<RoleRecord> {
    if (!isRoleName(name)) {
      throw new AccountRuleError(
        'invalid_role',
        'A machine name is a lower-case letter followed by letters, digits and underscores, 32 characters at most',
      );
    }
    const labels = cleanLabels(role.labels);
    if (Object.keys(labels).length === 0) {
      throw new AccountRuleError('invalid_role', 'A new role needs at least one label');
    }
    const permissions = role.permissions ?? [];
    this.#assertKnown(permissions, []);
    return this.#db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('roles')
        .values({ name, permissions, labels: JSON.stringify(labels) })
        .onConflict((oc) => oc.column('name').doNothing())
        .returning('name')
        .executeTakeFirst();
      if (inserted === undefined) {
        throw new AccountRuleError('name_taken', `A role named ${name} exists already`);
      }
      const row = await this.#selectRoles(trx).where('name', '=', name).executeTakeFirstOrThrow();
      return this.#toRole(row);
    });
  }

  /**
   * Changes a role that exists. An admin role takes label changes only. `labels` replaces the stored
   * map; omitted fields are kept. A permission must be one the farm knows or one the role holds
   * already, so a name a later version dropped can stay or go but never comes in anew.
   */
  async updateRole(
    name: string,
    change: { labels?: Labels | undefined; permissions?: string[] | undefined },
  ): Promise<RoleRecord> {
    return this.#db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('roles')
        .select(['is_admin', 'permissions'])
        .where('name', '=', name)
        .forUpdate()
        .executeTakeFirst();
      if (existing === undefined) {
        throw new AccountRuleError('role_not_found', `There is no role ${name}`);
      }
      if (change.permissions !== undefined) {
        if (existing.is_admin) {
          throw new AccountRuleError(
            'admin_role_protected',
            `The permissions of the ${name} role cannot be edited`,
          );
        }
        this.#assertKnown(change.permissions, existing.permissions);
      }
      const set = {
        ...(change.labels === undefined
          ? {}
          : { labels: JSON.stringify(cleanLabels(change.labels)) }),
        ...(change.permissions === undefined ? {} : { permissions: change.permissions }),
      };
      if (Object.keys(set).length > 0) {
        await trx.updateTable('roles').set(set).where('name', '=', name).execute();
      }
      const row = await this.#selectRoles(trx).where('name', '=', name).executeTakeFirstOrThrow();
      return this.#toRole(row);
    });
  }

  /** Throws unless every permission is known to the farm or already held by the role. */
  #assertKnown(permissions: readonly string[], held: readonly string[]): void {
    const known = new Set([...this.#knownPermissions(), ...held]);
    const unknown = permissions.filter((p) => !known.has(p));
    if (unknown.length > 0) {
      throw new AccountRuleError(
        'unknown_permissions',
        `Unknown permissions: ${unknown.join(', ')}`,
      );
    }
  }

  /** Deletes a role and takes it from its holders. An admin role is refused; an unknown name is a no-op. */
  async deleteRole(name: string): Promise<void> {
    const role = await this.#db
      .selectFrom('roles')
      .select('is_admin')
      .where('name', '=', name)
      .executeTakeFirst();
    if (role?.is_admin) {
      throw new AccountRuleError('admin_role_protected', `The ${name} role cannot be deleted`);
    }
    await this.#db.deleteFrom('roles').where('name', '=', name).execute();
  }

  /**
   * Brings the built-in roles up to the definitions (built-in roles design, section 5): creates roles
   * new to the record and adds new default permissions, but never re-adds what the owner removed or
   * recreates what the owner deleted. Runs at every start, after migrations; concurrent starts wait
   * for each other. A default permission the farm does not know is refused before anything is
   * written: delivery never takes anything back, so a misspelt name would stay for good.
   */
  async deliverBuiltinRoles(
    defs: readonly BuiltinRole[],
    options: { warn?: (message: string) => void } = {},
  ): Promise<void> {
    const known = new Set(this.#knownPermissions());
    const unknown = defs.flatMap((def) =>
      def.permissions.filter((p) => !known.has(p)).map((p) => `${def.name}: ${p}`),
    );
    if (unknown.length > 0) {
      throw new Error(`Built-in roles name unknown permissions (${unknown.join(', ')})`);
    }
    await this.#db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${DELIVERY_KEY}))`.execute(trx);
      const stored = await trx
        .selectFrom('system_state')
        .select('value')
        .where('key', '=', DELIVERY_KEY)
        .executeTakeFirst();
      const record = stored === undefined ? null : stored.value;
      if (record !== null && !isDeliveryRecord(record)) {
        // A broken record could hand out or lose permissions; better not to start.
        throw new Error(
          `The system_state entry ${DELIVERY_KEY} is not a map of role names to permission lists: ${JSON.stringify(record)}`,
        );
      }
      if (record === null && (await hasUsers(trx))) {
        options.warn?.(
          `The system_state entry ${DELIVERY_KEY} is missing on a farm with users; built-in roles that exist count as delivered with today's defaults.`,
        );
      }
      const existing = await trx.selectFrom('roles').select('name').execute();
      const plan = planDelivery(defs, record, new Set(existing.map((row) => row.name)));
      for (const role of plan.create) {
        await trx
          .insertInto('roles')
          .values({ name: role.name, permissions: [...role.permissions], is_admin: role.isAdmin })
          // The owner may create a role with this name while the server starts; it is left alone,
          // as a role that existed before (built-in roles design, section 5).
          .onConflict((oc) => oc.column('name').doNothing())
          .execute();
      }
      for (const { name, permissions } of plan.add) {
        await trx
          .updateTable('roles')
          .set({
            permissions: sql<string[]>`array(
              select distinct p from unnest(permissions || ${permissions}::text[]) as p order by p)`,
          })
          .where('name', '=', name)
          .execute();
      }
      await writeRecord(trx, plan.record);
    });
  }

  /**
   * Restores a built-in role (built-in roles design, section 7): creates it again or resets its
   * permissions to the defaults and clears its labels. Nobody is given the role. The admin role is
   * refused; it cannot be deleted and holds everything anyway.
   */
  async restoreBuiltinRole(def: BuiltinRole): Promise<RoleRecord> {
    if (def.isAdmin) {
      throw new AccountRuleError('admin_role_protected', `The ${def.name} role cannot be restored`);
    }
    return this.#db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${DELIVERY_KEY}))`.execute(trx);
      const permissions = [...def.permissions];
      await trx
        .insertInto('roles')
        .values({ name: def.name, permissions, labels: '{}', is_admin: false })
        .onConflict((oc) => oc.column('name').doUpdateSet({ permissions, labels: '{}' }))
        .execute();
      const stored = await trx
        .selectFrom('system_state')
        .select('value')
        .where('key', '=', DELIVERY_KEY)
        .executeTakeFirst();
      await writeRecord(trx, {
        ...((stored?.value ?? {}) as DeliveryRecord),
        [def.name]: def.permissions,
      });
      const row = await this.#selectRoles(trx)
        .where('name', '=', def.name)
        .executeTakeFirstOrThrow();
      return this.#toRole(row);
    });
  }

  #selectRoles(db: Kysely<Database>) {
    return db
      .selectFrom('roles')
      .select(['name', 'permissions', 'labels', 'is_admin'])
      .select((eb) =>
        eb
          .selectFrom('user_roles')
          .select(eb.fn.countAll<string>().as('n'))
          .whereRef('user_roles.role', '=', 'roles.name')
          .as('user_count'),
      );
  }

  #toRole(row: {
    name: string;
    permissions: string[];
    labels: unknown;
    is_admin: boolean;
    user_count: string | null;
  }): RoleRecord {
    return {
      name: row.name,
      permissions: this.#storedPermissionsOf(row),
      labels: cleanLabels((row.labels ?? {}) as Labels),
      isAdmin: row.is_admin,
      userCount: Number(row.user_count ?? 0),
    };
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

  /** Ends every session of the user except the one given; resolves to how many ended. */
  async deleteOtherSessions(userId: string, keptTokenHash: string): Promise<number> {
    const result = await this.#db
      .deleteFrom('sessions')
      .where('user_id', '=', userId)
      .where('id', '!=', keptTokenHash)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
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

/** PostgreSQL's refusal of a second row with the same unique value. */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/** The `system_state` key of the record of delivered built-in roles. */
const DELIVERY_KEY = 'builtin_roles';

function isDeliveryRecord(value: unknown): value is DeliveryRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (permissions) =>
        Array.isArray(permissions) && permissions.every((p) => typeof p === 'string'),
    )
  );
}

async function hasUsers(trx: Transaction<Database>): Promise<boolean> {
  return (await trx.selectFrom('users').select('id').limit(1).executeTakeFirst()) !== undefined;
}

async function writeRecord(trx: Transaction<Database>, record: DeliveryRecord): Promise<void> {
  const value = JSON.stringify(record);
  await trx
    .insertInto('system_state')
    .values({ key: DELIVERY_KEY, value })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
    .execute();
}

/** Label values trimmed, empty ones and unsupported languages dropped. */
function cleanLabels(labels: Labels): Labels {
  const clean: Labels = {};
  for (const language of LANGUAGES) {
    const text = labels[language]?.trim();
    if (text) clean[language] = text;
  }
  return clean;
}

/**
 * Throws when `userId` is the only holder of an admin role who is not blocked. Locks the admin role
 * rows first, so two concurrent changes cannot each see the other admin and both go through. Call it
 * before taking an admin role from a user, deleting or blocking them.
 */
export async function assertNotLastAdmin(
  trx: Transaction<Database>,
  userId: string,
): Promise<void> {
  await trx.selectFrom('roles').select('name').where('is_admin', '=', true).forUpdate().execute();
  const holders = await trx
    .selectFrom('user_roles')
    .innerJoin('roles', 'roles.name', 'user_roles.role')
    .innerJoin('users', 'users.id', 'user_roles.user_id')
    .select('user_roles.user_id')
    .distinct()
    .where('roles.is_admin', '=', true)
    .where('users.blocked_at', 'is', null)
    .execute();
  if (holders.length === 1 && holders[0]?.user_id === userId) {
    throw new AccountRuleError('last_admin', 'Cannot remove the last user with the admin role');
  }
}
