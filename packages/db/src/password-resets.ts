import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** Whose password a reset link sets, and until when. */
export interface PasswordReset {
  userId: string;
  username: string;
  expiresAt: Date;
}

/**
 * One-time links that set a new password (accounts spec 4). Only the hash of a link's token is
 * stored. A link of a blocked user does not exist for anyone who asks.
 */
export class PasswordResetRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Stores a link; the user's earlier one stops working. */
  async create(userId: string, tokenHash: string, now: Date, expiresAt: Date): Promise<void> {
    const values = { token_hash: tokenHash, created_at: now, expires_at: expiresAt };
    await this.#db
      .insertInto('password_resets')
      .values({ user_id: userId, ...values })
      .onConflict((conflict) => conflict.column('user_id').doUpdateSet(values))
      .execute();
  }

  /** The link with this token, or null when it is unknown, used, expired or of a blocked user. */
  async find(tokenHash: string, now: Date): Promise<PasswordReset | null> {
    const row = await this.#db
      .selectFrom('password_resets')
      .innerJoin('users', 'users.id', 'password_resets.user_id')
      .select(['password_resets.user_id', 'users.username', 'password_resets.expires_at'])
      .where('password_resets.token_hash', '=', tokenHash)
      .where('password_resets.expires_at', '>', now)
      .where('users.blocked_at', 'is', null)
      .executeTakeFirst();
    return row === undefined
      ? null
      : { userId: row.user_id, username: row.username, expiresAt: row.expires_at };
  }

  /**
   * Uses the link: sets the password and ends all of the user's sessions. Of two requests with one
   * link only the first gets anything; null when `find` would give null.
   */
  async use(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<{ userId: string; username: string } | null> {
    return this.#db.transaction().execute(async (trx) => {
      const link = await trx
        .deleteFrom('password_resets')
        .where('token_hash', '=', tokenHash)
        .where('expires_at', '>', now)
        .returning('user_id')
        .executeTakeFirst();
      if (link === undefined) return null;
      const user = await trx
        .updateTable('users')
        .set({ password_hash: passwordHash })
        .where('id', '=', link.user_id)
        .where('blocked_at', 'is', null)
        .returning(['id', 'username'])
        .executeTakeFirst();
      if (user === undefined) return null;
      await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
      return { userId: user.id, username: user.username };
    });
  }
}
