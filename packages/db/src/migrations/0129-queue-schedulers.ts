import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const SETTING_TABLES = ['farm_settings', 'user_settings', 'setting_values'] as const;

async function setMode(db: Kysely<unknown>, from: string, to: string): Promise<void> {
  for (const table of SETTING_TABLES) {
    await sql`update ${sql.table(table)} set value = ${JSON.stringify(to)}::jsonb
      where key = 'schedulerMode' and value = ${JSON.stringify(from)}::jsonb`.execute(db);
  }
}

async function modeCheck(db: Kysely<unknown>, values: string[]): Promise<void> {
  for (const column of ['from_mode', 'to_mode']) {
    const name = `scheduler_mode_changes_${column}_check`;
    await sql`alter table scheduler_mode_changes drop constraint if exists ${sql.raw(name)}`.execute(
      db,
    );
    await sql`alter table scheduler_mode_changes add constraint ${sql.raw(name)}
      check (${sql.raw(column)} in (${sql.join(values.map((value) => sql.lit(value)))}))`.execute(
      db,
    );
  }
}

/**
 * A scheduler per queue (scheduler rethink stage 7, spec 11.6): every queue names the scheduler that
 * picks its plates, the simple player at first; outside schedulers register with an id bound to the
 * API token that registered them; the farm switch turns automatic starts on and off, so `player`
 * becomes `on` in the setting and in the switch's history. `down` turns `on` back into `player` in
 * the setting only, since the history's older `on` entries are the old engine's.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues add column scheduler_id text not null default 'player'`.execute(db);
  await sql`comment on column queues.scheduler_id is ${sql.lit(
    'The scheduler that picks the queue’s plates: player, or the id of a registered outside scheduler. No reference: the player is not a row.',
  )}`.execute(db);
  await db.schema
    .createTable('outside_schedulers')
    .addColumn('id', 'text', (col) =>
      col.primaryKey().check(sql`id ~ '^[a-z0-9][a-z0-9-]{1,62}$' and id <> 'player'`),
    )
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('token_id', 'uuid', (col) => col.references('api_tokens.id').onDelete('set null'))
    .addColumn('imagines', 'boolean', (col) => col.notNull())
    .addColumn('registered_at', 'timestamptz', (col) => col.notNull())
    .addColumn('last_seen_at', 'timestamptz')
    .execute();
  await describeTable(
    db,
    'outside_schedulers',
    'Schedulers that run outside the server and registered through the API (scheduler rethink spec 11.6h). Queues name one by its id.',
    {
      id: 'The id the scheduler chose, such as longest-plate-first; player is reserved.',
      name: 'The name people see, such as Longest plate first.',
      token_id:
        'The API token that registered it and alone answers for it; null once that token is revoked, when another token may take the id over.',
      imagines:
        'Whether it answers imagined situations, which the forecast, the print dialog and the tiles ask.',
      registered_at: 'When it registered last.',
      last_seen_at: 'When it last read a request or answered; null before the first time.',
    },
  );
  await modeCheck(db, ['off', 'shadow', 'on', 'player']);
  await setMode(db, 'player', 'on');
  await sql`update scheduler_mode_changes set from_mode = 'on' where from_mode = 'player'`.execute(
    db,
  );
  await sql`update scheduler_mode_changes set to_mode = 'on' where to_mode = 'player'`.execute(db);
  await modeCheck(db, ['off', 'shadow', 'on']);
  await sql`comment on column scheduler_mode_changes.from_mode is
    'The mode before the change: off or on (automatic starts); shadow is the old engine''s, kept in the history.'`.execute(
    db,
  );
  await sql`comment on column scheduler_mode_changes.to_mode is
    'The mode after the change: off or on (automatic starts); shadow is the old engine''s, kept in the history.'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('outside_schedulers').execute();
  await sql`alter table queues drop column scheduler_id`.execute(db);
  await modeCheck(db, ['off', 'shadow', 'on', 'player']);
  await setMode(db, 'on', 'player');
}
