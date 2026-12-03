import { type Kysely, sql } from 'kysely';

/**
 * The printer's latest repair (clear-to-repair spec 4): who sent it out of service, when, from where
 * and why. Kept after the printer comes back, so its check says what the repair was for, and
 * replaced by the next repair.
 */
const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  [
    'repair_since',
    'When the printer was last sent to repair (out of service); null when it never was since this column exists.',
  ],
  [
    'repair_by_user_id',
    'Who sent it to repair; null when nobody is known (its own screen) or once that account is deleted.',
  ],
  ['repair_by_name', 'Their name at the time; null when nobody is known.'],
  [
    'repair_via',
    'Where it was sent from: `web`, `kiosk`, `bot`, `api` or `printer` (a file on its screen); null without a repair.',
  ],
  [
    'repair_reasons',
    'Why it went to repair, as keys of the fixed list in the code (`clogged_nozzle`, `adhesion`, `extruder`, `mechanical`, `heating`, `sensor_or_probe`, `other`), in list order; empty when nobody said.',
  ],
  ['repair_note', 'What a person wrote with the reason `other`; null without one.'],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('repair_since', 'timestamptz')
    .addColumn('repair_by_user_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addColumn('repair_by_name', 'text')
    .addColumn('repair_via', 'text', (col) =>
      col.check(sql`repair_via in ('web', 'kiosk', 'bot', 'api', 'printer')`),
    )
    .addColumn('repair_reasons', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('repair_note', 'text')
    .execute();
  await sql`alter table printers add constraint printers_repair_since
    check ((repair_since is null) = (repair_via is null))`.execute(db);
  for (const [column, text] of COLUMNS) {
    await sql`comment on column ${sql.ref(`printers.${column}`)} is ${sql.lit(text)}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers drop constraint printers_repair_since`.execute(db);
  await db.schema
    .alterTable('printers')
    .dropColumn('repair_since')
    .dropColumn('repair_by_user_id')
    .dropColumn('repair_by_name')
    .dropColumn('repair_via')
    .dropColumn('repair_reasons')
    .dropColumn('repair_note')
    .execute();
}
