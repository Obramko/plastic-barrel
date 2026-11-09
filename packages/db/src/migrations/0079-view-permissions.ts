import { type Kysely, sql } from 'kysely';

// Orders, queues, the catalog, stock and the "Needs details" list were open to everyone signed in. Each
// gets a view permission of its own (spec 6.2c), and every role and token that exists now gets all five,
// so nobody loses a page on the update. `presence.view` needs nothing: `presence.manage` includes it.
// Data only.

const VIEWS = ['orders.view', 'queues.view', 'catalog.view', 'stock.view', 'rejects.view'];

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    for (const view of VIEWS) {
      await sql`update ${sql.table(table)}
        set permissions = array_append(permissions, ${view})
        where not (${view} = any(permissions))`.execute(db);
    }
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    for (const view of [...VIEWS, 'presence.view']) {
      await sql`update ${sql.table(table)}
        set permissions = array_remove(permissions, ${view})`.execute(db);
    }
  }
}
