import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Default roles from spec 6.2. Built-in roles cannot be deleted, but their permissions can change. */
const DEFAULT_ROLES: Array<{ name: string; permissions: string[] }> = [
  {
    name: 'admin',
    permissions: [
      'notifications.view',
      'printers.manage',
      'printers.operate',
      'printers.view',
      'roles.manage',
      'tokens.own',
      'users.manage',
    ],
  },
  {
    name: 'operator',
    permissions: ['notifications.view', 'printers.operate', 'printers.view', 'tokens.own'],
  },
  { name: 'viewer', permissions: ['notifications.view', 'printers.view'] },
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('users')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('username', 'text', (col) => col.notNull().unique())
    .addColumn('password_hash', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createTable('roles')
    .addColumn('name', 'text', (col) => col.primaryKey())
    .addColumn('permissions', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('builtin', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await db.schema
    .createTable('user_roles')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('role', 'text', (col) =>
      col.notNull().references('roles.name').onDelete('cascade').onUpdate('cascade'),
    )
    .addPrimaryKeyConstraint('user_roles_pk', ['user_id', 'role'])
    .execute();
  await db.schema
    .createTable('sessions')
    .addColumn('id', 'text', (col) => col.primaryKey())
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createTable('api_tokens')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('token_hash', 'text', (col) => col.notNull().unique())
    .addColumn('permissions', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('last_used_at', 'timestamptz')
    .execute();
  await db.schema
    .createTable('notifications')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('kind', 'text', (col) => col.notNull())
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('printer_name', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('read_at', 'timestamptz')
    .execute();
  await db.schema
    .createIndex('notifications_created_at_idx')
    .on('notifications')
    .column('created_at')
    .execute();
  await db.schema
    .createTable('system_state')
    .addColumn('key', 'text', (col) => col.primaryKey())
    .addColumn('value', 'jsonb', (col) => col.notNull())
    .execute();

  await describeTable(db, 'users', 'A person who can sign in.', {
    id: 'User id.',
    username: 'Sign-in name, unique.',
    password_hash: 'argon2id hash of the password; never returned by the API.',
    created_at: 'When the user was created.',
  });
  await describeTable(db, 'roles', 'A named set of permissions (Drupal-style RBAC).', {
    name: 'Role name, for example `operator`.',
    permissions: 'Permission names granted by this role.',
    builtin: 'Shipped with the product; cannot be deleted, permissions can change.',
  });
  await describeTable(db, 'user_roles', 'Which roles each user has.', {
    user_id: 'The user.',
    role: 'The role.',
  });
  await describeTable(db, 'sessions', 'Browser sign-in sessions behind the `pb_session` cookie.', {
    id: 'SHA-256 hash of the cookie value; the value itself is never stored.',
    user_id: 'The signed-in user.',
    expires_at: 'When the session stops working.',
  });
  await describeTable(db, 'api_tokens', 'Bearer tokens for extensions and scripts.', {
    id: 'Token id.',
    user_id: 'Owner; the token never has more permissions than the owner has now.',
    name: 'Label chosen by the owner.',
    token_hash: 'SHA-256 hash of the token; the token is shown once and never stored.',
    permissions: 'Permissions requested for the token.',
    created_at: 'When the token was created.',
    last_used_at: 'When the token was last used; null if never.',
  });
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      id: 'Notification id.',
      kind: 'What happened, for example `print_finished` or `needs_check`.',
      printer_id: 'The printer it is about; null after the printer is deleted.',
      printer_name: 'Printer name at the time, kept when the printer is deleted.',
      created_at: 'When it happened.',
      read_at: 'When it was marked read; null while unread.',
    },
  );
  await describeTable(db, 'system_state', 'Small key-value facts about the manager itself.', {
    key: 'Fact name, for example `running` (used to detect an unclean shutdown).',
    value: 'JSON value.',
  });

  for (const role of DEFAULT_ROLES) {
    await sql`insert into roles (name, permissions, builtin) values (${role.name}, ${role.permissions}, true)`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of [
    'system_state',
    'notifications',
    'api_tokens',
    'sessions',
    'user_roles',
    'roles',
    'users',
  ]) {
    await db.schema.dropTable(table).execute();
  }
}
