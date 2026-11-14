import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Every command to a heater, the farm's and a person's, with how long the heater took to reach it
 * (notifications plan R24), so a restart still knows what the farm set and the farm learns how long
 * its heaters take.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('heater_actions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('printer_name', 'text', (col) => col.notNull())
    .addColumn('run_id', 'uuid', (col) => col.references('print_runs.id').onDelete('set null'))
    .addColumn('heater', 'text', (col) => col.notNull())
    .addColumn('heater_kind', 'text', (col) =>
      col.notNull().check(sql`heater_kind in ('nozzle', 'bed', 'other')`),
    )
    .addColumn('purpose', 'text', (col) =>
      col
        .notNull()
        .check(sql`purpose in ('preheat', 'start_cancelled', 'visit_prep', 'take_back', 'person')`),
    )
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('via', 'text', (col) => col.check(sql`via in ('web', 'bot')`))
    .addColumn('found_c', 'numeric', (col) => col.notNull())
    .addColumn('set_c', 'numeric', (col) => col.notNull())
    .addColumn('actual_c', 'numeric', (col) => col.notNull())
    .addColumn('set_at', 'timestamptz', (col) => col.notNull())
    .addColumn('reached_at', 'timestamptz')
    .addColumn('ended_at', 'timestamptz')
    .addColumn('end_reason', 'text', (col) =>
      col.check(
        sql`end_reason in ('reached', 'changed', 'print_started', 'resumed', 'spool_replaced', 'taken_back', 'offline', 'gave_up')`,
      ),
    )
    .execute();
  await db.schema
    .createIndex('heater_actions_open')
    .on('heater_actions')
    .column('printer_id')
    .where(sql.ref('ended_at'), 'is', null)
    .execute();
  await db.schema
    .createIndex('heater_actions_printer_kind_set')
    .on('heater_actions')
    .columns(['printer_id', 'heater_kind', 'set_at'])
    .execute();
  await describeTable(
    db,
    'heater_actions',
    "One command to one heater, from the farm or from a person (notifications plan R24), with how long the heater took to reach it. The farm follows a command that heats until the heater is within tolerance of it, its target changes, a print starts or goes on, the printer goes away, or three times the printer's pre-heat time passes; a command that lowers the target ends at once. The heat a print file applies by itself is not recorded. Rows are not pruned.",
    {
      id: 'The command.',
      printer_id: 'The printer; null once it is deleted.',
      printer_name: 'The printer’s name at the time.',
      run_id: 'The run open on the printer at the time, if any; null once the run is deleted.',
      heater: "Klipper's object name of the heater: extruder, extruder1, heater_bed.",
      heater_kind: '`nozzle`, `bed` or `other`.',
      purpose:
        '`preheat`, the bed before a print; `start_cancelled`, the farm’s heat taken off after a start that did not happen; `visit_prep`, a nozzle heated for the person on the way; `take_back`, the target found before `visit_prep` set again; `person`, a person’s command from the app or a channel, such as switching off every heater.',
      user_id:
        'The person who gave the command; null for the farm’s own and once the account is deleted.',
      via: '`web` or `bot` for a person’s command; null for the farm’s own.',
      found_c: 'The heater’s target before the command, in °C.',
      set_c: 'The target the command set, in °C.',
      actual_c: 'The heater’s temperature at the command, in °C.',
      set_at: 'When the command was sent.',
      reached_at:
        'The first reading within tolerance of the target (2 °C for a bed, 3 °C for a nozzle and any other heater); null when it was not reached.',
      ended_at:
        'When the farm stopped following the command; null while it follows it. A command that lowers the target ends when it is sent.',
      end_reason:
        'Why it stopped: `reached`, `changed` (the target changed on the printer), `print_started`, `resumed`, `spool_replaced`, `taken_back`, `offline` or `gave_up`; null while followed and for a command that lowered the target.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('heater_actions').execute();
}
