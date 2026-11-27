import { type Kysely, sql } from 'kysely';

/**
 * Settings and fields that nothing reads go. The stored values of the settings `shiftEndWaitMin`
 * (the old scheduler waited for the shift-end answer) and `spoolChangeMinS` (only the slowest spool
 * change counts) leave every level they are kept at; `down` leaves them out, so their defaults
 * would apply. The shift-end question loses the wait for its answer and what the old scheduler
 * planned when nobody answered; `down` brings both columns back empty, as migration 0100 made them.
 * Colour rules of orders and queue rows lose their mixing switch, which no check read; `down` brings
 * it back off on every rule, as migrations 0050 and 0126 made it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await removeSettings(db, ['shiftEndWaitMin', 'spoolChangeMinS']);
  await db.schema
    .alterTable('shift_end_questions')
    .dropColumn('waits_until')
    .dropColumn('outcome')
    .execute();
  await sql`comment on table shift_end_questions is ${sql.lit(`${QUESTIONS} and the answer.`)}`.execute(
    db,
  );
  for (const table of RULE_TABLES) {
    await db.schema.alterTable(table).dropColumn('mixing').execute();
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of RULE_TABLES) {
    await db.schema
      .alterTable(table)
      .addColumn('mixing', 'boolean', (col) => col.notNull().defaultTo(false))
      .execute();
    await db.schema
      .alterTable(table)
      .alterColumn('mixing', (col) => col.dropDefault())
      .execute();
    await sql`comment on column ${sql.raw(table)}.mixing is ${sql.lit(MIXING)}`.execute(db);
  }
  await db.schema
    .alterTable('shift_end_questions')
    .addColumn('waits_until', 'timestamptz')
    .addColumn('outcome', 'jsonb')
    .execute();
  await sql`comment on table shift_end_questions is ${sql.lit(
    `${QUESTIONS}, the wait for the answer and the answer.`,
  )}`.execute(db);
  await sql`comment on column shift_end_questions.waits_until is ${sql.lit(
    'Until when the printers that depend on the answer wait for it; null when they do not.',
  )}`.execute(db);
  await sql`comment on column shift_end_questions.outcome is ${sql.lit(
    'What the scheduler planned when the wait of the last ask ran out with no answer: when, the end it planned for, whether it started the prints, and per printer the plate and its end. Null otherwise.',
  )}`.execute(db);
}

const RULE_TABLES = ['order_colour_rules', 'queue_row_colour_rules'];
const MIXING = 'Whether a print may change to a filament of another value when a spool runs out.';

const QUESTIONS =
  'The question until when a person on site stays, when their shift has a flexible end (shift-end spec 11.2): one per person, location and local day, with its asks';

/** Deletes the stored values of `keys` for the farm, every person and every other level. */
async function removeSettings(db: Kysely<unknown>, keys: string[]): Promise<void> {
  for (const table of ['farm_settings', 'user_settings', 'setting_values']) {
    await sql`delete from ${sql.table(table)} where key = any(${keys})`.execute(db);
  }
}
