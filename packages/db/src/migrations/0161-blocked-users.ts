import { type Kysely, sql } from 'kysely';

/**
 * Blocking a user (accounts spec 3): a blocked person cannot get in by any way, and what they had
 * stays for when the block ends.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users
    add column blocked_at timestamptz,
    add column blocked_by_id uuid references users (id) on delete set null`.execute(db);
  await sql`comment on column users.blocked_at is ${sql.lit(
    'When someone blocked the user, who then has no permissions and cannot sign in; null while they are not blocked.',
  )}`.execute(db);
  await sql`comment on column users.blocked_by_id is ${sql.lit(
    'Who blocked the user; null while they are not blocked, and once that account is deleted.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users
    drop column blocked_by_id,
    drop column blocked_at`.execute(db);
}
