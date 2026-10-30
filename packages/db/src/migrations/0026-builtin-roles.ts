import { type Kysely, sql } from 'kysely';
import type { MigrationWarn } from './0005-places.ts';
import { describeTable } from './comments.ts';

/**
 * The default permissions of the built-in roles in this version. A copy, never an import of the live
 * constant: later changes to the defaults reach a farm through delivery at start, not through this
 * migration (built-in roles design, section 5).
 */
const DELIVERED: Record<string, string[]> = {
  admin: [
    'channels.link',
    'clearing.hold',
    'notifications.manage',
    'notifications.view',
    'printers.manage',
    'printers.operate',
    'printers.view',
    'roles.manage',
    'settings.manage',
    'tokens.own',
    'users.manage',
  ],
  operator: ['notifications.view', 'printers.operate', 'printers.view', 'tokens.own'],
  viewer: ['notifications.view', 'printers.view'],
};

export async function up(db: Kysely<unknown>, warn: MigrationWarn = () => {}): Promise<void> {
  // Before this version an owner could trim the admin role; from now on it holds everything.
  const admin = await sql<{
    permissions: string[];
  }>`select permissions from roles where name = 'admin'`.execute(db);
  const stored = admin.rows[0]?.permissions;
  const regained =
    DELIVERED.admin?.filter((p) => stored !== undefined && !stored.includes(p)) ?? [];
  if (regained.length > 0) {
    warn(
      `The admin role now holds every permission, including ones removed from it before: ${regained.join(', ')}.`,
    );
  }
  await sql`alter table roles
              add column labels jsonb not null default '{}',
              add column is_admin boolean not null default false`.execute(db);
  await sql`update roles set is_admin = true where name = 'admin'`.execute(db);
  const { rows } = await sql<{ name: string }>`select name from roles where builtin`.execute(db);
  const record = Object.fromEntries(
    rows.flatMap((row) => {
      const permissions = DELIVERED[row.name];
      return permissions === undefined ? [] : [[row.name, permissions]];
    }),
  );
  await sql`insert into system_state (key, value) values ('builtin_roles', ${JSON.stringify(record)})
            on conflict (key) do nothing`.execute(db);
  await sql`alter table roles drop column builtin`.execute(db);
  await describeTable(
    db,
    'roles',
    'A named set of permissions (Drupal-style RBAC). A role is built-in when the code lists its name; upgrades add to built-in roles but never take anything away.',
    {
      name: 'Machine name, never changes, for example `operator`.',
      permissions:
        'Permission names granted by this role; ignored for a role with `is_admin`, which holds every permission.',
      labels:
        'Display names by language, for example `{"en": "Camera watchers"}`; a missing language falls back to the default.',
      is_admin:
        'True only for `admin`: holds every permission the farm knows and cannot be deleted. Set by the code, never by a screen.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table roles add column builtin boolean not null default false`.execute(db);
  await sql`update roles set builtin = true where name in ('admin', 'operator', 'viewer')`.execute(
    db,
  );
  await sql`alter table roles drop column labels, drop column is_admin`.execute(db);
  await sql`delete from system_state where key = 'builtin_roles'`.execute(db);
  // Labels the owner typed are lost here; the old schema has nowhere to keep them.
  await describeTable(db, 'roles', 'A named set of permissions (Drupal-style RBAC).', {
    name: 'Role name, for example `operator`.',
    permissions: 'Permission names granted by this role.',
    builtin: 'Shipped with the product; cannot be deleted, permissions can change.',
  });
}
