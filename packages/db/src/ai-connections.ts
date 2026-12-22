import { AI_USES, type AiUse, type AiUseExtra, type AiUseId } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { AiConnectionsTable, Database } from './database.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

export type AiConnectionKind = 'openai' | 'anthropic';

/** A connection as people see it: whether a key is set, never the key. */
export interface AiConnection {
  id: string;
  name: string;
  preset: string;
  kind: AiConnectionKind;
  baseUrl: string;
  model: string;
  acceptsImages: boolean;
  hasKey: boolean;
  checkedAt: Date | null;
  createdAt: Date;
  /** The last day the key is valid, "YYYY-MM-DD", as the person entered it; null when not entered. */
  keyValidUntil: string | null;
  /** Since when checks find the key rejected; null while it works. */
  keyRejectedAt: Date | null;
}

/** What the farm needs to reach the model, with the key decrypted. Never leaves the server. */
export interface AiConnectionSecrets {
  kind: AiConnectionKind;
  baseUrl: string;
  model: string;
  key: string | null;
}

export interface NewAiConnection {
  name: string;
  preset: string;
  kind: AiConnectionKind;
  baseUrl: string;
  model: string;
  acceptsImages: boolean;
  key: string | null;
  keyValidUntil?: string | null;
}

/**
 * A change; a missing `key` keeps the stored one, `null` removes it. A new key without
 * `keyValidUntil` clears the date, which belonged to the old key.
 */
export type AiConnectionChange = Partial<Omit<NewAiConnection, 'preset' | 'kind'>>;

export type AiConnectionErrorCode = 'not_found' | 'needs_images';

export class AiConnectionError extends Error {
  readonly code: AiConnectionErrorCode;

  constructor(code: AiConnectionErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function connectionOf(row: Selectable<AiConnectionsTable>): AiConnection {
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    kind: row.kind as AiConnectionKind,
    baseUrl: row.base_url,
    model: row.model,
    acceptsImages: row.accepts_images,
    hasKey: row.key_encrypted !== null,
    checkedAt: row.checked_at,
    createdAt: row.created_at,
    keyValidUntil: row.key_valid_until,
    keyRejectedAt: row.key_rejected_at,
  };
}

/** The columns of a connection, with its date as "YYYY-MM-DD" text rather than a midnight Date. */
const COLUMNS = [
  'id',
  'name',
  'preset',
  'kind',
  'base_url',
  'model',
  'accepts_images',
  'key_encrypted',
  'checked_at',
  'created_at',
  sql<string | null>`to_char(key_valid_until, 'YYYY-MM-DD')`.as('key_valid_until'),
  'key_rejected_at',
] as const;

/**
 * AI connections and the uses that pick them (colour suggestions spec, "AI connections"). Keys are
 * encrypted at rest like printer API keys; only `config` and `connectionFor` decrypt them.
 */
export class AiConnectionRepository {
  readonly #db: Kysely<Database>;
  readonly #key: Buffer;
  readonly #uses: readonly AiUse[];

  constructor(db: Kysely<Database>, secretKey: Buffer, uses: readonly AiUse[] = AI_USES) {
    this.#db = db;
    this.#key = secretKey;
    this.#uses = uses;
  }

  async list(): Promise<AiConnection[]> {
    const rows = await this.#db
      .selectFrom('ai_connections')
      .select(COLUMNS)
      .orderBy('name')
      .execute();
    return rows.map(connectionOf);
  }

  async create(input: NewAiConnection, now: Date): Promise<AiConnection> {
    const row = await this.#db
      .insertInto('ai_connections')
      .values({
        name: input.name,
        preset: input.preset,
        kind: input.kind,
        base_url: input.baseUrl,
        model: input.model,
        accepts_images: input.acceptsImages,
        key_encrypted: this.#encrypt(input.key),
        key_valid_until: this.#encrypt(input.key) === null ? null : (input.keyValidUntil ?? null),
        created_at: now,
      })
      .returning(COLUMNS)
      .executeTakeFirstOrThrow();
    return connectionOf(row);
  }

  /** Null when there is no such connection. */
  async update(id: string, change: AiConnectionChange): Promise<AiConnection | null> {
    const row = await this.#db
      .updateTable('ai_connections')
      .set({
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.baseUrl === undefined ? {} : { base_url: change.baseUrl }),
        ...(change.model === undefined ? {} : { model: change.model }),
        ...(change.acceptsImages === undefined ? {} : { accepts_images: change.acceptsImages }),
        ...this.#keyChange(change),
      })
      .where('id', '=', id)
      .returning(COLUMNS)
      .executeTakeFirst();
    return row === undefined ? null : connectionOf(row);
  }

  /** Removes the connection; the uses that picked it are not used any more. */
  async remove(id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('ai_connections')
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  /** A check got an answer: the key works. */
  async markChecked(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('ai_connections')
      .set({ checked_at: at, key_rejected_at: null })
      .where('id', '=', id)
      .execute();
  }

  /** A check found the key rejected; the first such time since it last worked stays. */
  async markRejected(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('ai_connections')
      .set({ key_rejected_at: at })
      .where('id', '=', id)
      .where('key_rejected_at', 'is', null)
      .execute();
  }

  async config(id: string): Promise<AiConnectionSecrets | null> {
    const row = await this.#db
      .selectFrom('ai_connections')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : this.#secretsOf(row);
  }

  /** Each use that picked a connection, with the connection's id. */
  async uses(): Promise<Map<string, string>> {
    const rows = await this.#db.selectFrom('ai_uses').selectAll().execute();
    return new Map(rows.map((row) => [row.use, row.connection_id]));
  }

  /** What the farm allowed each picked use to send besides the necessary. */
  async useSends(): Promise<Map<string, AiUseExtra[]>> {
    const rows = await this.#db.selectFrom('ai_uses').selectAll().execute();
    return new Map(rows.map((row) => [row.use, this.#sendsOf(row)]));
  }

  /**
   * Picks a connection for a use, or none. A use that needs images picks only one that takes them.
   * `sends` is what it may send besides the necessary; left out, a use keeps what it had.
   */
  async setUse(
    use: AiUseId,
    connectionId: string | null,
    sends?: readonly AiUseExtra[],
  ): Promise<void> {
    if (connectionId === null) {
      await this.#db.deleteFrom('ai_uses').where('use', '=', use).execute();
      return;
    }
    const row = await this.#db
      .selectFrom('ai_connections')
      .select('accepts_images')
      .where('id', '=', connectionId)
      .executeTakeFirst();
    if (row === undefined) throw new AiConnectionError('not_found', 'No such AI connection.');
    const needsImages = this.#uses.find((u) => u.id === use)?.needs.includes('images') ?? false;
    if (needsImages && !row.accepts_images) {
      throw new AiConnectionError('needs_images', 'This use needs a model that takes pictures.');
    }
    const allowed = sends === undefined ? {} : { sends: [...sends] };
    await this.#db
      .insertInto('ai_uses')
      .values({ use, connection_id: connectionId, ...allowed })
      .onConflict((oc) => oc.column('use').doUpdateSet({ connection_id: connectionId, ...allowed }))
      .execute();
  }

  /** The connection a use picked, with what it takes to reach it; null when the use is not used. */
  async connectionFor(
    use: AiUseId,
  ): Promise<(AiConnection & { config: AiConnectionSecrets; sends: AiUseExtra[] }) | null> {
    const row = await this.#db
      .selectFrom('ai_uses')
      .innerJoin('ai_connections', 'ai_connections.id', 'ai_uses.connection_id')
      .select([...COLUMNS, 'ai_uses.use', 'ai_uses.sends'])
      .where('ai_uses.use', '=', use)
      .executeTakeFirst();
    return row === undefined
      ? null
      : { ...connectionOf(row), config: this.#secretsOf(row), sends: this.#sendsOf(row) };
  }

  /** The use's own extras the row allows; one it no longer has is not sent. */
  #sendsOf(row: { use: string; sends: string[] }): AiUseExtra[] {
    const extras = this.#uses.find((use) => use.id === row.use)?.extras ?? [];
    return extras.filter((extra) => row.sends.includes(extra));
  }

  /** A new key starts with no rejection and the date given with it; no key has no date. */
  #keyChange(change: AiConnectionChange) {
    if (change.key === undefined) {
      return change.keyValidUntil === undefined ? {} : { key_valid_until: change.keyValidUntil };
    }
    const encrypted = this.#encrypt(change.key);
    return {
      key_encrypted: encrypted,
      key_rejected_at: null,
      key_valid_until: encrypted === null ? null : (change.keyValidUntil ?? null),
    };
  }

  #encrypt(key: string | null): string | null {
    return key === null || key === '' ? null : encryptSecret(key, this.#key);
  }

  #secretsOf(row: Selectable<AiConnectionsTable>): AiConnectionSecrets {
    return {
      kind: row.kind as AiConnectionKind,
      baseUrl: row.base_url,
      model: row.model,
      key: row.key_encrypted === null ? null : decryptSecret(row.key_encrypted, this.#key),
    };
  }
}
