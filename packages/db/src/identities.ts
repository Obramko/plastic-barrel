import type { Kysely } from 'kysely';
import { NO_PASSWORD } from './accounts.ts';
import type { Database } from './database.ts';

/** An outside account, such as a Google account, as the provider names it. */
export interface OutsideAccount {
  /** Who vouches for the account, such as `google`. */
  provider: string;
  /** The provider's stable key of the account (the ID token's `sub`). */
  subject: string;
  email: string;
  /** The Workspace domain (`hd`); null for a personal account. */
  domain: string | null;
}

/** An outside account linked to a farm user. */
export interface IdentityRecord extends OutsideAccount {
  userId: string;
  createdAt: Date;
}

/** A user that signing in created. */
export interface SignedUpUser {
  id: string;
  username: string;
  awaitingRoleSince: Date;
}

/** Usernames are at most this long (`Username` in the API). */
const USERNAME_MAX = 64;

/** How many numbered names `signUp` tries before it gives up. */
const NAME_TRIES = 1000;

/** Thrown inside a transaction to undo it when the account turns out to be linked already. */
class AccountTaken extends Error {}

/**
 * Outside accounts linked to farm users (Google spec 5.4). An account links to one user at most, and
 * a user holds one account of each provider. No token of the provider is kept.
 */
export class IdentityRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async find(provider: string, subject: string): Promise<IdentityRecord | null> {
    const row = await this.#db
      .selectFrom('user_identities')
      .selectAll()
      .where('provider', '=', provider)
      .where('subject', '=', subject)
      .executeTakeFirst();
    return row === undefined ? null : toIdentity(row);
  }

  async listByUser(userId: string): Promise<IdentityRecord[]> {
    const rows = await this.#db
      .selectFrom('user_identities')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('provider')
      .execute();
    return rows.map(toIdentity);
  }

  /** The address of each user's account of the provider, by user id. */
  async emailsByUser(provider: string): Promise<Map<string, string>> {
    const rows = await this.#db
      .selectFrom('user_identities')
      .select(['user_id', 'email'])
      .where('provider', '=', provider)
      .execute();
    return new Map(rows.map((row) => [row.user_id, row.email]));
  }

  /**
   * Links the account to the user, in place of the user's earlier account of the same provider.
   * `taken` when another user holds the account; linking it to the same user again keeps the link
   * and stores the address it has now.
   */
  async link(account: OutsideAccount & { userId: string; now: Date }): Promise<'linked' | 'taken'> {
    return this.#db.transaction().execute(async (trx) => {
      const held = await trx
        .selectFrom('user_identities')
        .select('user_id')
        .where('provider', '=', account.provider)
        .where('subject', '=', account.subject)
        .forUpdate()
        .executeTakeFirst();
      if (held !== undefined && held.user_id !== account.userId) return 'taken';
      if (held !== undefined) {
        await trx
          .updateTable('user_identities')
          .set({ email: account.email, domain: account.domain })
          .where('provider', '=', account.provider)
          .where('subject', '=', account.subject)
          .execute();
        return 'linked';
      }
      await trx
        .deleteFrom('user_identities')
        .where('user_id', '=', account.userId)
        .where('provider', '=', account.provider)
        .execute();
      const inserted = await trx
        .insertInto('user_identities')
        .values(identityRow(account))
        .onConflict((oc) => oc.columns(['provider', 'subject']).doNothing())
        .returning('user_id')
        .executeTakeFirst();
      return inserted === undefined ? 'taken' : 'linked';
    });
  }

  /** Removes the user's account of the provider; false when there was none. */
  async unlink(userId: string, provider: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('user_identities')
      .where('user_id', '=', userId)
      .where('provider', '=', provider)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }

  /**
   * Creates a user for an account that signs in for the first time (Google spec 5.5): no password,
   * no roles, waiting for a role since `now`, with the account linked. The username is `username`,
   * or with `-2`, `-3` and so on when that is taken. `taken` when the account is linked already;
   * then no user is created.
   */
  async signUp(
    account: OutsideAccount & { username: string; now: Date },
  ): Promise<SignedUpUser | 'taken'> {
    try {
      return await this.#db.transaction().execute(async (trx) => {
        let user: { id: string; username: string } | undefined;
        for (let n = 1; user === undefined && n <= NAME_TRIES; n += 1) {
          const username = numbered(account.username, n);
          user = await trx
            .insertInto('users')
            .values({
              username,
              password_hash: NO_PASSWORD,
              awaiting_role_since: account.now,
            })
            .onConflict((oc) => oc.column('username').doNothing())
            .returning(['id', 'username'])
            .executeTakeFirst();
        }
        if (user === undefined) {
          throw new Error(`No free username after ${account.username}-${NAME_TRIES}`);
        }
        const linked = await trx
          .insertInto('user_identities')
          .values(identityRow({ ...account, userId: user.id }))
          .onConflict((oc) => oc.columns(['provider', 'subject']).doNothing())
          .returning('user_id')
          .executeTakeFirst();
        if (linked === undefined) throw new AccountTaken();
        return { id: user.id, username: user.username, awaitingRoleSince: account.now };
      });
    } catch (error) {
      if (error instanceof AccountTaken) return 'taken';
      throw error;
    }
  }
}

/** The name itself for 1, else the name cut short enough to carry `-n` within the limit. */
function numbered(username: string, n: number): string {
  if (n === 1) return username.slice(0, USERNAME_MAX);
  const suffix = `-${n}`;
  return `${username.slice(0, USERNAME_MAX - suffix.length)}${suffix}`;
}

function identityRow(account: OutsideAccount & { userId: string; now: Date }) {
  return {
    provider: account.provider,
    subject: account.subject,
    user_id: account.userId,
    email: account.email,
    domain: account.domain,
    created_at: account.now,
  };
}

function toIdentity(row: {
  provider: string;
  subject: string;
  user_id: string;
  email: string;
  domain: string | null;
  created_at: Date;
}): IdentityRecord {
  return {
    provider: row.provider,
    subject: row.subject,
    email: row.email,
    domain: row.domain,
    userId: row.user_id,
    createdAt: row.created_at,
  };
}
