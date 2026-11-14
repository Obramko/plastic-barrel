import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The channels an action can come from (notifications plan R3). */
const VIA = sql`('web', 'bot', 'printer')`;

/**
 * Actions keep the channel they came from (notifications design section 10, plan R3): a table of
 * the clears, confirmed checks and replaced spools with the person and the channel, and the channel
 * of a start, an "I'm going" and a presence change on their own rows.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('farm_actions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('kind', 'text', (col) =>
      col.notNull().check(sql`kind in ('plate_cleared', 'check_confirmed', 'spool_replaced')`),
    )
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('printer_name', 'text', (col) => col.notNull())
    .addColumn('location_id', 'uuid', (col) =>
      col.notNull().references('locations.id').onDelete('cascade'),
    )
    .addColumn('run_id', 'uuid', (col) => col.references('print_runs.id').onDelete('set null'))
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('via', 'text', (col) => col.notNull().check(sql`via in ${VIA}`))
    .addColumn('at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createIndex('farm_actions_location_at')
    .on('farm_actions')
    .columns(['location_id', 'at'])
    .execute();
  await db.schema
    .createIndex('farm_actions_user_location_at')
    .on('farm_actions')
    .columns(['user_id', 'location_id', 'at'])
    .execute();
  await describeTable(
    db,
    'farm_actions',
    'One action a person or a printer took at the farm (notifications plan R3): a plate that waited cleared, a check confirmed, a spool replaced, with who did it and the channel it came from. It answers who made the last visit of a day, who worked outside their presence and when a person last acted. Kept for good: the delivery log setting does not prune it.',
    {
      id: 'The action.',
      kind: '`plate_cleared` for a plate that waited and was cleared (a plate cleared twice has one row, the first), `check_confirmed` for a confirmed check, `spool_replaced` for a full spool put on.',
      printer_id: 'The printer; null once it was deleted.',
      printer_name: 'The printer’s name at the time, kept for when the printer is gone.',
      location_id: 'The location the printer was in at the time.',
      run_id:
        'The run whose plate was cleared, else the run on the printer at the time; null without one, or once the run is deleted.',
      user_id:
        'The person who did it; null when nobody is known, such as a plate a print started on or a service file, or once the account is deleted.',
      via: 'Where it came from: `web` for the app, `bot` for a channel extension such as the chat bot, `printer` for the printer itself (a service file, a macro or a print started on a plate that waited).',
      at: 'When it happened.',
    },
  );
  const channels = {
    print_runs: [
      'started_via',
      'Where the start came from: `web` for the app, `bot` for a channel extension, `printer` for a print begun on the printer itself; null for a start the scheduler made and for runs from before it was kept.',
    ],
    on_my_way: [
      'via',
      'Where the answer came from: `web` for the app, `bot` for a channel extension; null for answers from before it was kept.',
    ],
    presence_changes: [
      'via',
      'Where the change was said: `web` for the app, `bot` for a channel extension; null for changes from before it was kept.',
    ],
  } as const;
  for (const [table, [column, text]] of Object.entries(channels)) {
    await db.schema
      .alterTable(table)
      .addColumn(column, 'text', (col) => col.check(sql`${sql.ref(column)} in ${VIA}`))
      .execute();
    await sql`comment on column ${sql.ref(`${table}.${column}`)} is ${sql.lit(text)}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('presence_changes').dropColumn('via').execute();
  await db.schema.alterTable('on_my_way').dropColumn('via').execute();
  await db.schema.alterTable('print_runs').dropColumn('started_via').execute();
  await db.schema.dropTable('farm_actions').execute();
}
