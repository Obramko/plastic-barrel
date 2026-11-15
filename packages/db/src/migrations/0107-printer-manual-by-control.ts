import { type Kysely, sql } from 'kysely';

/**
 * A printer the farm switched to manual because a person acted on it from the farm (printer control
 * spec 3.2): who did it, from where, with which action, when, whether the reminder of 3.4 went out,
 * and when the last action was. A restart keeps them, so the reminder still comes.
 */
const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  [
    'manual_by_user_id',
    'Who switched the printer to manual by acting on it from the farm; null when a person set the mode, or once that account is deleted. A kiosk’s action names the kiosk’s account.',
  ],
  ['manual_by_name', 'Their name at the time; null when a person set the mode.'],
  [
    'manual_via',
    'Where they acted from: `web`, `kiosk`, `bot` or `api`; null when a person set the mode.',
  ],
  [
    'manual_action',
    'The action that switched the printer, such as `home`; null when a person set the mode.',
  ],
  [
    'manual_since',
    'When the action switched the printer to manual; null when a person set the mode.',
  ],
  [
    'manual_reminded',
    'Whether the reminder that the printer is still in manual went out for this switch, or a print started after it, so it comes at most once.',
  ],
  [
    'last_control_at',
    'When a person last acted on the printer from the farm since the switch; null when a person set the mode.',
  ],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('manual_by_user_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('manual_by_name', 'text')
    .addColumn('manual_via', 'text')
    .addColumn('manual_action', 'text')
    .addColumn('manual_since', 'timestamptz')
    .addColumn('manual_reminded', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('last_control_at', 'timestamptz')
    .execute();
  for (const [column, text] of COLUMNS) {
    await sql`comment on column ${sql.ref(`printers.${column}`)} is ${sql.lit(text)}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .dropColumn('manual_by_user_id')
    .dropColumn('manual_by_name')
    .dropColumn('manual_via')
    .dropColumn('manual_action')
    .dropColumn('manual_since')
    .dropColumn('manual_reminded')
    .dropColumn('last_control_at')
    .execute();
}
