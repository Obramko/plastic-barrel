import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The guided filament changes under way (filament change design, rule 2). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table filament_changes (
    printer_id uuid primary key references printers(id) on delete cascade,
    tool integer not null check (tool >= 0),
    step text not null
      check (step in ('unload', 'pull', 'insert', 'load', 'look', 'feed', 'done')),
    failure text,
    attempt integer not null check (attempt >= 1),
    temp_c double precision not null,
    found_c double precision not null,
    in_pause boolean not null,
    from_auto boolean not null,
    spool jsonb,
    take_from_printer_id uuid references printers(id) on delete set null,
    recorded boolean not null,
    old_out boolean not null,
    sensor_loaded boolean not null,
    heat_off boolean not null,
    started_at timestamptz not null,
    started_by_user_id uuid references users(id) on delete set null,
    started_by_name text,
    started_via text not null check (started_via in ('web', 'kiosk', 'bot', 'api')),
    acted_at timestamptz not null
  )`.execute(db);
  await describeTable(
    db,
    'filament_changes',
    'A filament change a person is led through, at most one per printer, with the step it stands at. The row goes once the change ends.',
    {
      printer_id: 'The printer whose filament changes.',
      tool: 'The head whose filament changes, from 0.',
      step: 'Where it stands: the printer works in `unload`, `load` and `feed`; a person acts in `pull`, `insert` and `look`; `done` waits for the spool to be written down and for what comes next.',
      failure:
        'What the printer said when its last work of this change failed; null while it works or once it did it.',
      attempt: 'How many times the new filament was put in, the current one included.',
      temp_c: 'The nozzle temperature it unloads, loads and feeds at, in °C.',
      found_c: 'The target of the nozzle before the change, in °C; 0 when it was off.',
      in_pause: 'Whether a paused print waits behind the change.',
      from_auto: 'Whether the printer was in auto when the change began.',
      spool:
        'The spool chosen to go in, as Spoolman described it then: its id, names, material and colours; null until one is chosen.',
      take_from_printer_id: 'The printer the chosen spool is taken from; null when it is on none.',
      recorded: 'Whether the farm wrote down what is on the printer now.',
      old_out: 'Whether a person or the filament sensor said the old filament is out.',
      sensor_loaded:
        'Whether the filament sensor of the head read filament when the person was asked to pull it out; only then does the sensor move the step on.',
      heat_off: 'Whether the farm switched the nozzle off because nobody acted.',
      started_at: 'When the change began.',
      started_by_user_id: 'Who began it; null for a kiosk and once that account is deleted.',
      started_by_name: 'Their name at the time; null when nobody is known.',
      started_via: 'Where it was begun: `web`, `kiosk`, `bot` or `api`.',
      acted_at: 'When someone last acted, or the printer last finished its work.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table filament_changes`.execute(db);
}
