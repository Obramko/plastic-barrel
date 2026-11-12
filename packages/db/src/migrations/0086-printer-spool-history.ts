import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const CAUSES = sql`('printer', 'picked', 'replaced', 'taken', 'archived')`;

/** Which Spoolman spool sat on which printer and tool, from when to when (spec 4.5.13). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('printer_spool_history')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('tool', 'integer', (col) => col.check(sql`tool >= 0`))
    .addColumn('spool_id', 'text', (col) => col.notNull())
    .addColumn('filament_id', 'text')
    .addColumn('loaded_at', 'timestamptz', (col) => col.notNull())
    .addColumn('loaded_by', 'text', (col) => col.notNull().check(sql`loaded_by in ${CAUSES}`))
    .addColumn('unloaded_at', 'timestamptz')
    .addColumn('unloaded_by', 'text', (col) => col.check(sql`unloaded_by in ${CAUSES}`))
    .addCheckConstraint(
      'printer_spool_history_unloaded_check',
      sql`(unloaded_at is null) = (unloaded_by is null) and (unloaded_at is null or unloaded_at >= loaded_at)`,
    )
    .execute();
  // One spool at a time on each tool of a printer, and on the active spool of one without tools.
  await db.schema
    .createIndex('printer_spool_history_open_idx')
    .on('printer_spool_history')
    .unique()
    .expression(sql`printer_id, coalesce(tool, -1)`)
    .where(sql.ref('unloaded_at'), 'is', null)
    .execute();
  await db.schema
    .createIndex('printer_spool_history_printer_idx')
    .on('printer_spool_history')
    .columns(['printer_id', 'loaded_at'])
    .execute();
  await describeTable(
    db,
    'printer_spool_history',
    'Which Spoolman spool sat on which printer and tool, from when to when (spec 4.5.13). Spoolman does not know where a spool is, so the farm keeps it from the spools printers report and people put on. Kept from the moment it was first recorded; nothing older is known.',
    {
      id: 'Identifier.',
      printer_id: 'The printer.',
      tool: "The tool, from 0, as the printer's T0, T1… macros name it; null for the active spool of a printer without tool macros.",
      spool_id: "Spoolman's id of the spool, as text.",
      filament_id:
        "Spoolman's id of the spool's filament when the spool was loaded, as text; null when it was not known.",
      loaded_at:
        'When the farm learned the spool was on the tool. A change while the manager was down or the printer away counts from when it was seen.',
      loaded_by:
        'What put it there: `printer` (the printer reported it), `picked` (a person picked the spool), `replaced` ("spool replaced" picked it).',
      unloaded_at: 'When the farm learned the spool left the tool; null while it is still on it.',
      unloaded_by:
        'What took it off: the cause of the spool that followed it, `printer` when the printer reported no spool, `taken` when it went to another printer, `archived` when the printer was archived; null while it is on.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printer_spool_history').execute();
}
