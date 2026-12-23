import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** AI clients that read the farm over MCP (MCP design, "Data"). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table ai_client_connections (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references users(id) on delete cascade,
    kind text not null check (kind in ('oauth', 'token')),
    name text not null,
    client_id text,
    return_host text,
    parts text[] not null,
    created_at timestamptz not null,
    last_used_at timestamptz
  )`.execute(db);
  await sql`create index ai_client_connections_user on ai_client_connections (user_id)`.execute(db);
  await sql`create table ai_client_tokens (
    hash text primary key,
    connection_id uuid not null references ai_client_connections(id) on delete cascade,
    kind text not null check (kind in ('access', 'refresh', 'static')),
    expires_at timestamptz,
    used_at timestamptz
  )`.execute(db);
  await sql`create index ai_client_tokens_connection on ai_client_tokens (connection_id)`.execute(
    db,
  );
  await describeTable(
    db,
    'ai_client_connections',
    'An AI client, such as Claude, that a person let read the farm over MCP.',
    {
      id: 'Primary key.',
      user_id: 'The person who connected it; it never sees more than they do.',
      kind: 'How it signs in: `oauth` through the page that asks, `token` with a token made by hand.',
      name: 'What the client calls itself, or the name a person gave the token.',
      client_id: 'The address of the client’s metadata document; null for a token.',
      return_host: 'The host the sign-in returned to; null for a token.',
      parts:
        'What the person let it see: `printers`, `production`, `orders`, `customers`, `people`, `stock`.',
      created_at: 'When it was connected.',
      last_used_at:
        'When it last asked, written at most once a minute; null before the first time.',
    },
  );
  await describeTable(
    db,
    'ai_client_tokens',
    'The tokens of AI clients, as hashes. A row goes once it expired.',
    {
      hash: 'SHA-256 of the token.',
      connection_id: 'The connection it belongs to.',
      kind: '`access` opens `/mcp` for an hour, `refresh` gives a new pair, `static` opens `/mcp` until it is deleted.',
      expires_at: 'When it stops working; null for `static`.',
      used_at:
        'When a refresh token was first used. A use much later means that someone copied it, and ends the connection.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table ai_client_tokens`.execute(db);
  await sql`drop table ai_client_connections`.execute(db);
}
