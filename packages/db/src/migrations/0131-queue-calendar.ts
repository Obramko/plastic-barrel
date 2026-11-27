import { type Kysely, sql } from 'kysely';

/**
 * Two more conditions on a queue (scheduler rethink spec 6.6): the days of the week its prints may
 * run on, and a window of time its prints start and end inside, both on the whole print.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues add column days smallint[]`.execute(db);
  await sql`alter table queues add column window_from timestamptz`.execute(db);
  await sql`alter table queues add column window_to timestamptz`.execute(db);
  await sql`alter table queues add constraint queues_days
    check (days is null or days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[])`.execute(db);
  await sql`alter table queues add constraint queues_window
    check (window_from is null or window_to is null or window_from < window_to)`.execute(db);
  await sql`comment on column queues.days is ${sql.lit(
    'The days of the week its prints may run on, 1 Monday to 7 Sunday, in the location’s zone; a print passes when every day it runs on is one of them. Null: any day.',
  )}`.execute(db);
  await sql`comment on column queues.window_from is ${sql.lit(
    'Its prints start at this moment or later; null: no limit.',
  )}`.execute(db);
  await sql`comment on column queues.window_to is ${sql.lit(
    'Its prints end at this moment or earlier; null: no limit.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues drop column days, drop column window_from, drop column window_to`.execute(
    db,
  );
}
