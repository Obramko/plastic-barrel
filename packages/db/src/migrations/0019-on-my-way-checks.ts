import { type Kysely, sql } from 'kysely';

/** An "on my way" ends with both a time and a reason or is open with neither, and runs out after it began. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table on_my_way add constraint on_my_way_ended_check check ((ended_at is null) = (end_reason is null))`.execute(
    db,
  );
  await sql`alter table on_my_way add constraint on_my_way_until_check check (until > since)`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table on_my_way drop constraint on_my_way_until_check`.execute(db);
  await sql`alter table on_my_way drop constraint on_my_way_ended_check`.execute(db);
}
