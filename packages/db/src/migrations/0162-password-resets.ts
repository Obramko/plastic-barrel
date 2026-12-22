import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** One-time links that set a new password (accounts spec 4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('password_resets')
    .addColumn('user_id', 'uuid', (col) =>
      col.primaryKey().references('users.id').onDelete('cascade'),
    )
    .addColumn('token_hash', 'text', (col) => col.notNull().unique())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'password_resets',
    'Links that let a person set a new password without the old one, at most one per user: a new link replaces the one before it. A row goes when its link is used, when the password changes in another way and when the user is blocked.',
    {
      user_id: 'Whose password the link sets. Deleting the user deletes the link.',
      token_hash: 'SHA-256 of the token in the link. The token itself is never stored.',
      created_at: 'When the link was made.',
      expires_at: 'When the link stops working.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('password_resets').execute();
}
