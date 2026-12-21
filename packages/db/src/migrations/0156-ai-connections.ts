import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * AI connections the owner adds and the uses that pick one (colour suggestions spec, "AI
 * connections"). A use without a row is not used, and nothing leaves the farm for it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table ai_connections (
    id uuid primary key default gen_random_uuid(),
    name text not null unique,
    preset text not null,
    kind text not null check (kind in ('openai', 'anthropic')),
    base_url text not null,
    model text not null,
    accepts_images boolean not null default false,
    key_encrypted text,
    checked_at timestamptz,
    created_at timestamptz not null
  )`.execute(db);
  await sql`create table ai_uses (
    use text primary key,
    connection_id uuid not null references ai_connections(id) on delete cascade
  )`.execute(db);
  await describeTable(
    db,
    'ai_connections',
    'A model at an AI provider that the farm may ask, such as for colour suggestions. Added by the owner; used only where a use picks it.',
    {
      id: 'Connection id.',
      name: 'What people see, by default "<model> (<provider>)".',
      preset:
        'The ready preset it was made from, such as `openrouter`, or `custom` for an address the person entered.',
      kind: '`openai`: an OpenAI-compatible chat completions API; `anthropic`: the Anthropic Messages API.',
      base_url: 'The base address of the API.',
      model: "The model's id at the provider.",
      accepts_images:
        'Whether the model takes pictures as well as text: from the provider where it says so, otherwise ticked by the person. A use that needs pictures picks only such a connection.',
      key_encrypted:
        'The API key, encrypted with PB_SECRET_KEY. Null for a provider that needs none. No answer of the API carries it.',
      checked_at: 'When a check last got an answer from the model; null before the first one.',
      created_at: 'When the connection was added.',
    },
  );
  await describeTable(
    db,
    'ai_uses',
    'Which AI connection a place in the farm asks. A use with no row is not used.',
    {
      use: 'The use, such as `colour_suggestions`.',
      connection_id:
        'The connection it asks; removing the connection makes the use not used again.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table ai_uses`.execute(db);
  await sql`drop table ai_connections`.execute(db);
}
