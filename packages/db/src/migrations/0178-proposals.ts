import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * What the farm proposed to do for a person, until they press its button (bot commands spec), and
 * which message of a chat shows it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table proposals (
    id uuid primary key default gen_random_uuid(),
    revision integer not null default 0,
    state text not null check (state in
      ('asking', 'ready', 'running', 'waiting', 'done', 'failed', 'cancelled', 'expired')),
    action text not null,
    mode text not null check (mode in ('simple', 'smart')),
    input jsonb not null,
    view jsonb not null,
    outcome jsonb,
    user_id uuid not null references users(id) on delete cascade,
    channel text not null,
    address text not null,
    language text not null,
    created_at timestamptz not null,
    changed_at timestamptz not null,
    expires_at timestamptz not null,
    ran_at timestamptz,
    undone_at timestamptz,
    remind_at timestamptz,
    news_at timestamptz
  )`.execute(db);
  await sql`create index proposals_user on proposals (user_id)`.execute(db);
  await sql`create index proposals_created on proposals (created_at)`.execute(db);
  await sql`create index proposals_news on proposals (channel, news_at) where news_at is not null`.execute(
    db,
  );
  await describeTable(
    db,
    'proposals',
    'What a person asked the farm for in plain words, as the farm understood it. Nothing happens before they press its button. One that never ran is deleted after 7 days.',
    {
      id: 'Primary key; the buttons of the message carry it.',
      revision:
        'Grows with every change, so that a button of an older message does nothing and two presses run it once.',
      state:
        '`asking` a question, `ready` for its button, `running`, `waiting` for Klipper to take a command, `done`, `failed`, `cancelled` by the person, `expired`.',
      action: 'What it does, such as `pause_print` or `add_to_queue`.',
      mode: 'How the words were understood: `simple` with one request to a model, `smart` with the farm’s tools.',
      input:
        'The checked input of the action: ids and numbers. The person’s message is never stored.',
      view: 'The question or the card the person sees now, with its choices.',
      outcome: 'What the action did, as its undo needs it; null before it ran.',
      user_id: 'The person who asked; only they can answer it, and it acts with their permissions.',
      channel: 'The channel of the chat, such as `telegram`.',
      address: 'The chat in that channel.',
      language: 'The language of its texts.',
      created_at: 'When the person asked.',
      changed_at: 'When it last changed.',
      expires_at: 'Until when its buttons work before it runs.',
      ran_at: 'When the button was pressed and it ran; null before.',
      undone_at: 'When the person undid it; null when they did not.',
      remind_at:
        'When to ask once more about a print paused to be cancelled; null when there is nothing to remind of.',
      news_at:
        'When it changed without an answer of the person, so that the chat shows it; null when it never did.',
    },
  );
  await sql`alter table channel_messages add column proposal_id uuid`.execute(db);
  await sql`comment on column channel_messages.proposal_id is ${sql.lit(
    'The proposal the message shows, so that its next state is edited into it; null for any other message. It may be deleted already.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table channel_messages drop column proposal_id`.execute(db);
  await sql`drop table proposals`.execute(db);
}
