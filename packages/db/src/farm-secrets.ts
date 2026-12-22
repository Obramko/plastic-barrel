import type { Kysely } from 'kysely';
import type { Database } from './database.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

/** What a farm secret is for. New ones are added here. */
export type FarmSecretKey =
  | 'github_token'
  | 'spoolman_password'
  | 'google_client_secret'
  | 'google_service_account_key'
  | 'push_vapid_keys';

/**
 * Credentials the farm uses to reach outside services, encrypted at rest like printer API keys.
 * Nothing here is ever returned by the API; callers only learn whether a secret is set.
 */
export class FarmSecretRepository {
  readonly #db: Kysely<Database>;
  readonly #key: Buffer;

  constructor(db: Kysely<Database>, secretKey: Buffer) {
    this.#db = db;
    this.#key = secretKey;
  }

  async get(key: FarmSecretKey): Promise<string | null> {
    const row = await this.#db
      .selectFrom('farm_secrets')
      .select('value_encrypted')
      .where('key', '=', key)
      .executeTakeFirst();
    return row === undefined ? null : decryptSecret(row.value_encrypted, this.#key);
  }

  /** When the secret was last set, or null when it is not set. */
  async updatedAt(key: FarmSecretKey): Promise<Date | null> {
    const row = await this.#db
      .selectFrom('farm_secrets')
      .select('updated_at')
      .where('key', '=', key)
      .executeTakeFirst();
    return row?.updated_at ?? null;
  }

  async set(key: FarmSecretKey, value: string, now: Date): Promise<void> {
    const values = { key, value_encrypted: encryptSecret(value, this.#key), updated_at: now };
    await this.#db
      .insertInto('farm_secrets')
      .values(values)
      .onConflict((oc) =>
        oc.column('key').doUpdateSet({
          value_encrypted: values.value_encrypted,
          updated_at: values.updated_at,
        }),
      )
      .execute();
  }

  async clear(key: FarmSecretKey): Promise<void> {
    await this.#db.deleteFrom('farm_secrets').where('key', '=', key).execute();
  }
}
