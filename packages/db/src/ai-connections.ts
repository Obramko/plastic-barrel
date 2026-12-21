import { AI_USES, type AiUse, type AiUseId } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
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
}

/** A change; a missing `key` keeps the stored one, `null` removes it. */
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
  };
}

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
    const rows = await this.#db.selectFrom('ai_connections').selectAll().orderBy('name').execute();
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
        created_at: now,
      })
      .returningAll()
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
        ...(change.key === undefined ? {} : { key_encrypted: this.#encrypt(change.key) }),
      })
      .where('id', '=', id)
      .returningAll()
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

  async markChecked(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('ai_connections')
      .set({ checked_at: at })
      .where('id', '=', id)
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

  /** Picks a connection for a use, or none. A use that needs images picks only one that takes them. */
  async setUse(use: AiUseId, connectionId: string | null): Promise<void> {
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
    await this.#db
      .insertInto('ai_uses')
      .values({ use, connection_id: connectionId })
      .onConflict((oc) => oc.column('use').doUpdateSet({ connection_id: connectionId }))
      .execute();
  }

  /** The connection a use picked, with what it takes to reach it; null when the use is not used. */
  async connectionFor(
    use: AiUseId,
  ): Promise<(AiConnection & { config: AiConnectionSecrets }) | null> {
    const row = await this.#db
      .selectFrom('ai_uses')
      .innerJoin('ai_connections', 'ai_connections.id', 'ai_uses.connection_id')
      .selectAll('ai_connections')
      .where('ai_uses.use', '=', use)
      .executeTakeFirst();
    return row === undefined ? null : { ...connectionOf(row), config: this.#secretsOf(row) };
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
