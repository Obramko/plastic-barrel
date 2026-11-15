import { type Kysely, sql } from 'kysely';

/**
 * Who did what to a printer from the farm (printer control spec 9.2 to 9.4): an entry of the printer
 * log keeps the person's account and where they acted from, so repeated moves by one person merge
 * into one entry, and whether the printer refused the command.
 */
const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  [
    'user_id',
    'The account of the person who acted, for the entries of printer control; null for other entries, or once that account is deleted.',
  ],
  [
    'via',
    'Where the person acted from: `web`, `kiosk`, `bot` or `api`; null for entries that are not a person’s action.',
  ],
  [
    'failed',
    'Whether the printer refused the command the entry records; `message` then holds its answer.',
  ],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printer_log')
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('via', 'text')
    .addColumn('failed', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  for (const [column, text] of COLUMNS) {
    await sql`comment on column ${sql.ref(`printer_log.${column}`)} is ${sql.lit(text)}`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printer_log')
    .dropColumn('user_id')
    .dropColumn('via')
    .dropColumn('failed')
    .execute();
}
