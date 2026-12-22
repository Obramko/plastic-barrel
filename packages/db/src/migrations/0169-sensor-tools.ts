import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Which head each filament sensor of a printer watches (untracked filament per head design 11.3). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printers
    add column sensor_tools jsonb not null default '{}',
    add column filament_out_tool integer`.execute(db);
  await sql`alter table printer_tools
    add column empty_sensor_seen boolean not null default false`.execute(db);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    sensor_tools:
      'The head (tool, from 0) each filament sensor watches, by the sensor’s name, as a person said; a sensor left out watches the whole printer.',
    filament_out_tool:
      'The head the filament ran out on while `filament_out` is set and a sensor watches that head alone; null for the whole printer.',
  });
  await describeTable(
    db,
    'printer_tools',
    'What each tool of a printer with tool macros (`T0`, `T1`) holds, as the printer last reported it or a person said; a printer without them has no rows.',
    {
      empty_sensor_seen:
        'Whether the tool’s own filament sensor has read none since the tool became empty; only then does it end the mark by reading filament.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_tools drop column empty_sensor_seen`.execute(db);
  await sql`alter table printers drop column sensor_tools, drop column filament_out_tool`.execute(
    db,
  );
}
