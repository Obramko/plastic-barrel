import type { Kysely, Selectable } from 'kysely';
import type { Database, PasskeysTable } from './database.ts';

/** What adding a passkey stores. */
export interface NewPasskey {
  userId: string;
  /** The device's own id of the passkey, base64url. */
  credentialId: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  /** The host name it was added under; browsers offer it there only. */
  host: string;
  name: string;
}

export interface PasskeyRecord extends NewPasskey {
  id: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** How many passkeys a person may have. */
export const PASSKEYS_MAX = 20;

/** Passkeys linked to farm users (accounts spec 5). */
export class PasskeyRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async listByUser(userId: string): Promise<PasskeyRecord[]> {
    const rows = await this.#db
      .selectFrom('passkeys')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toPasskey);
  }

  async findByCredential(credentialId: string): Promise<PasskeyRecord | null> {
    const row = await this.#db
      .selectFrom('passkeys')
      .selectAll()
      .where('credential_id', '=', credentialId)
      .executeTakeFirst();
    return row === undefined ? null : toPasskey(row);
  }

  /** Adds a passkey; null when the device's id is stored already, for whomever. */
  async add(input: NewPasskey, now: Date): Promise<PasskeyRecord | null> {
    const row = await this.#db
      .insertInto('passkeys')
      .values({
        user_id: input.userId,
        credential_id: input.credentialId,
        public_key: Buffer.from(input.publicKey),
        counter: input.counter,
        transports: input.transports,
        host: input.host,
        name: input.name,
        created_at: now,
        last_used_at: null,
      })
      .onConflict((conflict) => conflict.column('credential_id').doNothing())
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toPasskey(row);
  }

  /** Records a sign-in with the passkey. */
  async used(id: string, counter: number, now: Date): Promise<void> {
    await this.#db
      .updateTable('passkeys')
      .set({ counter, last_used_at: now })
      .where('id', '=', id)
      .execute();
  }

  /** Removes a passkey of this user; false when they have none with that id. */
  async remove(userId: string, id: string): Promise<boolean> {
    const gone = await this.#db
      .deleteFrom('passkeys')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return gone.numDeletedRows > 0n;
  }
}

function toPasskey(row: Selectable<PasskeysTable>): PasskeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    credentialId: row.credential_id,
    publicKey: new Uint8Array(row.public_key),
    counter: Number(row.counter),
    transports: row.transports,
    host: row.host,
    name: row.name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}
