import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('farm_settings')
    .addColumn('key', 'text', (col) => col.primaryKey())
    .addColumn('value', 'jsonb', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createTable('user_settings')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('key', 'text', (col) => col.notNull())
    .addColumn('value', 'jsonb', (col) => col.notNull())
    .addPrimaryKeyConstraint('user_settings_pk', ['user_id', 'key'])
    .execute();

  await describeTable(
    db,
    'farm_settings',
    'Farm-wide setting values; a missing key means the default from code.',
    {
      key: 'Setting name, for example `visitToleranceMin`.',
      value: 'JSON value; ignored when it is no longer valid for the setting.',
      updated_at: 'When the value was last changed.',
    },
  );
  await describeTable(
    db,
    'user_settings',
    'A person’s own overrides of farm settings; a missing key means the farm value.',
    {
      user_id: 'The person.',
      key: 'Setting name, for example `language`.',
      value: 'JSON value; ignored when it is no longer valid for the setting.',
    },
  );

  await sql`update roles set permissions = array_append(permissions, 'settings.manage') where name = 'admin'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update roles set permissions = array_remove(permissions, 'settings.manage')`.execute(
    db,
  );
  await db.schema.dropTable('user_settings').execute();
  await db.schema.dropTable('farm_settings').execute();
}
