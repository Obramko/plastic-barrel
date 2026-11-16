import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Sign-in with Google (F178): the outside accounts linked to farm users, and the users that signing
 * in created and that wait for an admin to give them a role (Google spec 5.4, 5.5 and 10).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('user_identities')
    .addColumn('provider', 'text', (col) => col.notNull())
    .addColumn('subject', 'text', (col) => col.notNull())
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('email', 'text', (col) => col.notNull())
    .addColumn('domain', 'text')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('user_identities_pkey', ['provider', 'subject'])
    .execute();
  await db.schema
    .createIndex('user_identities_user_provider')
    .on('user_identities')
    .columns(['user_id', 'provider'])
    .unique()
    .execute();
  await describeTable(
    db,
    'user_identities',
    'Outside accounts a farm user signs in with, such as a Google account (Google spec 5). An account links to one user at most, and a user holds one account of each provider. The farm keeps no tokens of the provider.',
    {
      provider: 'Who vouches for the account: `google`.',
      subject: 'The provider’s stable key of the account (the ID token’s `sub`).',
      user_id: 'The farm user who signs in with it; the link goes with the user.',
      email:
        'The account’s address when it was last linked, shown on the account page and the Access tab.',
      domain: 'The Workspace domain of the account (`hd`); null for a personal account.',
      created_at: 'When the account was linked.',
    },
  );

  await db.schema.alterTable('users').addColumn('awaiting_role_since', 'timestamptz').execute();
  await sql`comment on column users.awaiting_role_since is ${sql.lit(
    'When signing in with an outside account created this user, who has no role yet; null once an admin gives any role, and for every user an admin created.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').dropColumn('awaiting_role_since').execute();
  await db.schema.dropTable('user_identities').execute();
}
