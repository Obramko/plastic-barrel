import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update roles set permissions = array_append(permissions, 'notifications.manage') where name = 'admin'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update roles set permissions = array_remove(permissions, 'notifications.manage')`.execute(
    db,
  );
}
