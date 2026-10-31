import { type Kysely, sql } from 'kysely';

// Archiving and deleting a printer were part of `printers.manage`. They become permissions of their
// own: everyone who could manage printers keeps archiving, and deleting an archived printer for good
// is given to nobody (the admin role holds every permission through `is_admin`). Data only.

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_append(permissions, 'printers.archive')
      where 'printers.manage' = any(permissions) and not ('printers.archive' = any(permissions))`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_remove(array_remove(permissions, 'printers.archive'), 'printers.delete')
      where 'printers.archive' = any(permissions) or 'printers.delete' = any(permissions)`.execute(
      db,
    );
  }
}
