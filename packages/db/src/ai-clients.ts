import type { Kysely, Selectable } from 'kysely';
import type { AiClientConnectionsTable, Database } from './database.ts';

/** What connecting an AI client stores. */
export interface NewAiClient {
  userId: string;
  kind: 'oauth' | 'token';
  name: string;
  /** The address of the client's metadata document; null for a token. */
  clientId: string | null;
  returnHost: string | null;
  parts: string[];
}

export interface AiClientConnection extends NewAiClient {
  id: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface NewClientToken {
  hash: string;
  kind: 'access' | 'refresh' | 'static';
  /** Null for a token that works until it is deleted. */
  expiresAt: Date | null;
}

/** The AI clients people let read the farm, and their tokens (MCP design, "Data"). */
export class AiClientRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * `replaces` deletes the person's other connections of the same client, but for those of programs
   * on computers: each of them may be on a computer of its own.
   */
  async create(
    input: NewAiClient,
    tokens: readonly NewClientToken[],
    now: Date,
    replaces: boolean,
  ): Promise<AiClientConnection> {
    return this.#db.transaction().execute(async (trx) => {
      if (replaces) {
        await trx
          .deleteFrom('ai_client_connections')
          .where('user_id', '=', input.userId)
          .where('client_id', '=', input.clientId)
          .where('return_host', 'not in', ['localhost', '127.0.0.1'])
          .execute();
      }
      const row = await trx
        .insertInto('ai_client_connections')
        .values({
          user_id: input.userId,
          kind: input.kind,
          name: input.name,
          client_id: input.clientId,
          return_host: input.returnHost,
          parts: input.parts,
          created_at: now,
          last_used_at: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await addTokens(trx, row.id, tokens);
      return toConnection(row);
    });
  }

  /** The connection an access or fixed token opens now. */
  async findByToken(hash: string, now: Date): Promise<AiClientConnection | null> {
    const row = await this.#db
      .selectFrom('ai_client_tokens as token')
      .innerJoin('ai_client_connections as connection', 'connection.id', 'token.connection_id')
      .selectAll('connection')
      .where('token.hash', '=', hash)
      .where('token.kind', '!=', 'refresh')
      .where((eb) => eb.or([eb('token.expires_at', 'is', null), eb('token.expires_at', '>', now)]))
      .executeTakeFirst();
    return row === undefined ? null : toConnection(row);
  }

  /**
   * Uses a refresh token and stores the new ones. A second use within `graceMs` of the first is a
   * client that asked twice or lost the answer; a later one is a copied token, so the
   * connection is deleted and the answer says whose it was.
   */
  async refresh(
    hash: string,
    clientId: string,
    tokens: readonly NewClientToken[],
    now: Date,
    graceMs: number,
  ): Promise<'refreshed' | 'unknown' | { endedOf: string }> {
    return this.#db.transaction().execute(async (trx) => {
      const token = await trx
        .selectFrom('ai_client_tokens as token')
        .innerJoin('ai_client_connections as connection', 'connection.id', 'token.connection_id')
        .select(['connection.id', 'connection.user_id', 'token.used_at'])
        .where('token.hash', '=', hash)
        .where('token.kind', '=', 'refresh')
        .where('token.expires_at', '>', now)
        .where('connection.client_id', '=', clientId)
        // The connection's lock, so that a refresh and the deletion of a stolen one take turns.
        .forUpdate()
        .executeTakeFirst();
      if (token === undefined) return 'unknown';
      if (token.used_at !== null && now.getTime() - token.used_at.getTime() > graceMs) {
        await trx.deleteFrom('ai_client_connections').where('id', '=', token.id).execute();
        return { endedOf: token.user_id };
      }
      if (token.used_at === null) {
        await trx
          .updateTable('ai_client_tokens')
          .set({ used_at: now })
          .where('hash', '=', hash)
          .execute();
      }
      await addTokens(trx, token.id, tokens);
      return 'refreshed';
    });
  }

  async list(userId: string): Promise<AiClientConnection[]> {
    const rows = await this.#db
      .selectFrom('ai_client_connections')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toConnection);
  }

  /** Whether the person had it. */
  async delete(userId: string, id: string): Promise<boolean> {
    const { numDeletedRows } = await this.#db
      .deleteFrom('ai_client_connections')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return numDeletedRows > 0n;
  }

  /** Deletes a connection whoever it is of, when the server finds that it must end. */
  async drop(id: string): Promise<void> {
    await this.#db.deleteFrom('ai_client_connections').where('id', '=', id).execute();
  }

  async touch(id: string, now: Date): Promise<void> {
    await this.#db
      .updateTable('ai_client_connections')
      .set({ last_used_at: now })
      .where('id', '=', id)
      .execute();
  }

  /** Deletes the tokens past their time, and the connections left without any. */
  async prune(now: Date): Promise<void> {
    await this.#db.deleteFrom('ai_client_tokens').where('expires_at', '<=', now).execute();
    await this.#db
      .deleteFrom('ai_client_connections')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('ai_client_tokens')
              .select('hash')
              .whereRef('connection_id', '=', 'ai_client_connections.id'),
          ),
        ),
      )
      .execute();
  }
}

async function addTokens(
  db: Kysely<Database>,
  connectionId: string,
  tokens: readonly NewClientToken[],
): Promise<void> {
  if (tokens.length === 0) return;
  await db
    .insertInto('ai_client_tokens')
    .values(
      tokens.map(({ hash, kind, expiresAt }) => ({
        hash,
        connection_id: connectionId,
        kind,
        expires_at: expiresAt,
        used_at: null,
      })),
    )
    .execute();
}

function toConnection(row: Selectable<AiClientConnectionsTable>): AiClientConnection {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    name: row.name,
    clientId: row.client_id,
    returnHost: row.return_host,
    parts: row.parts,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}
