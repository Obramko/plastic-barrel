import { type Kysely, sql } from 'kysely';

/**
 * A restart of Klipper a person armed to run once the printer is free (F208): its kind, who armed it
 * and when. A restart of the manager keeps it, so the printer still restarts after the print.
 */
const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  [
    'restart_after_print_kind',
    'The restart a person armed to run once the printer is free: `klipper` or `firmware`; null when none waits. Every start waits until it went through.',
  ],
  [
    'restart_after_print_by_user_id',
    'Who armed the restart; null when none waits, or once that account is deleted.',
  ],
  ['restart_after_print_by_name', 'Their name at the time; null when none waits.'],
  ['restart_after_print_since', 'When the restart was armed; null when none waits.'],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('restart_after_print_kind', 'text', (col) =>
      col.check(sql`restart_after_print_kind in ('klipper', 'firmware')`),
    )
    .addColumn('restart_after_print_by_user_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('restart_after_print_by_name', 'text')
    .addColumn('restart_after_print_since', 'timestamptz')
    .execute();
  await sql`alter table printers add constraint printers_restart_after_print_since
    check ((restart_after_print_kind is null) = (restart_after_print_since is null))`.execute(db);
  for (const [column, text] of COLUMNS) {
    await sql`comment on column ${sql.ref(`printers.${column}`)} is ${sql.lit(text)}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers drop constraint printers_restart_after_print_since`.execute(db);
  await db.schema
    .alterTable('printers')
    .dropColumn('restart_after_print_kind')
    .dropColumn('restart_after_print_by_user_id')
    .dropColumn('restart_after_print_by_name')
    .dropColumn('restart_after_print_since')
    .execute();
}
