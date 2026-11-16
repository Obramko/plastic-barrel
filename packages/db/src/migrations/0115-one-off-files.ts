import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Plain printing (F175): one-off files, the runs that print them and service plates. A one-off file is
 * an upload in the state `one_off`; its runs and its files on printers point back at it, a run can
 * come from the slicer, a plate can be a service plate, and a slicer plate can be remembered as a
 * one-off choice instead of a link to a farm plate.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plate_uploads drop constraint plate_uploads_state_check`.execute(db);
  await sql`alter table plate_uploads add constraint plate_uploads_state_check
    check (state in ('waiting', 'confirmed', 'discarded', 'one_off'))`.execute(db);
  await sql`comment on column plate_uploads.state is ${sql.lit(
    '`waiting`, `confirmed`, `discarded` or `one_off` (a file kept to print on its own, with no plate).',
  )}`.execute(db);

  await sql`alter table print_runs drop constraint print_runs_started_via_check`.execute(db);
  await sql`alter table print_runs add constraint print_runs_started_via_check
    check (started_via in ('web', 'bot', 'printer', 'slicer'))`.execute(db);
  await sql`comment on column print_runs.started_via is ${sql.lit(
    'Where the start came from: `web` for the app, `bot` for a channel extension, `printer` for a print begun on the printer itself, `slicer` for a file sent from the slicer with a printer chosen; null for a start the scheduler made and for runs from before it was kept.',
  )}`.execute(db);

  for (const table of ['print_runs', 'printer_files']) {
    await db.schema
      .alterTable(table)
      .addColumn('upload_id', 'uuid', (col) =>
        col.references('plate_uploads.id').onDelete('set null'),
      )
      .execute();
    await db.schema.createIndex(`${table}_upload`).on(table).column('upload_id').execute();
  }
  await sql`comment on column print_runs.upload_id is ${sql.lit(
    'The one-off file the run printed; null for a run of a plate version or of a file that was never an upload, and once the upload is deleted. Linking the upload to a plate sets `version_id` on its runs.',
  )}`.execute(db);
  await sql`comment on column printer_files.upload_id is ${sql.lit(
    'The one-off file this file on the printer was sent from; null for a file of a plate version and for any other, and once the upload is deleted.',
  )}`.execute(db);

  await db.schema
    .alterTable('plates')
    .addColumn('service', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await sql`comment on column plates.service is ${sql.lit(
    'True for a service plate, such as a bed-cleaning print: it yields no parts, the scheduler never picks it and order, part and product pages never offer it. Fixed when the plate is made.',
  )}`.execute(db);

  await db.schema
    .alterTable('slicer_plate_links')
    .addColumn('kind', 'text', (col) =>
      col.notNull().defaultTo('plate').check(sql`kind in ('plate', 'one_off')`),
    )
    .addColumn('one_off_printer_id', 'uuid', (col) =>
      col.references('printers.id').onDelete('set null'),
    )
    .execute();
  await sql`alter table slicer_plate_links alter column plate_id drop not null`.execute(db);
  await sql`alter table slicer_plate_links add constraint slicer_plate_links_target_check
    check ((kind = 'plate' and plate_id is not null) or (kind = 'one_off' and plate_id is null))`.execute(
    db,
  );
  await describeTable(
    db,
    'slicer_plate_links',
    'A plate of a slicer project linked to a plate of the farm (OrcaSlicer plugin design, release 2): a send of that slicer plate through a slicer address of the profile goes to the linked plate. One link per profile, project and plate key. A link can instead remember the choice to print the slicer plate once (plain printing, F175), on one printer or on the farm’s pick.',
    {
      kind: '`plate` for a link to a farm plate, `one_off` for a remembered choice to print the slicer plate once with no plate.',
      plate_id:
        'The farm plate the slicer plate goes to; deleting the plate deletes the link. Null for a one-off link.',
      one_off_printer_id:
        'For a one-off link, the printer the person chose to print on; null when the farm picks one, for a link to a plate, and once the printer is deleted.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(
    db,
    'slicer_plate_links',
    'A plate of a slicer project linked to a plate of the farm (OrcaSlicer plugin design, release 2): a send of that slicer plate through a slicer address of the profile goes to the linked plate. One link per profile, project and plate key.',
    {
      plate_id: 'The farm plate the slicer plate goes to; deleting the plate deletes the link.',
    },
  );
  await sql`comment on column plate_uploads.state is ${sql.lit(
    '`waiting`, `confirmed` or `discarded`.',
  )}`.execute(db);
  await sql`delete from slicer_plate_links where kind = 'one_off'`.execute(db);
  await sql`alter table slicer_plate_links drop constraint slicer_plate_links_target_check`.execute(
    db,
  );
  await sql`alter table slicer_plate_links alter column plate_id set not null`.execute(db);
  await db.schema
    .alterTable('slicer_plate_links')
    .dropColumn('one_off_printer_id')
    .dropColumn('kind')
    .execute();

  await db.schema.alterTable('plates').dropColumn('service').execute();

  for (const table of ['printer_files', 'print_runs']) {
    await db.schema.alterTable(table).dropColumn('upload_id').execute();
  }

  await sql`update print_runs set started_via = null where started_via = 'slicer'`.execute(db);
  await sql`alter table print_runs drop constraint print_runs_started_via_check`.execute(db);
  await sql`alter table print_runs add constraint print_runs_started_via_check
    check (started_via in ('web', 'bot', 'printer'))`.execute(db);
  await sql`comment on column print_runs.started_via is ${sql.lit(
    'Where the start came from: `web` for the app, `bot` for a channel extension, `printer` for a print begun on the printer itself; null for a start the scheduler made and for runs from before it was kept.',
  )}`.execute(db);

  await sql`update plate_uploads set state = 'discarded' where state = 'one_off'`.execute(db);
  await sql`alter table plate_uploads drop constraint plate_uploads_state_check`.execute(db);
  await sql`alter table plate_uploads add constraint plate_uploads_state_check
    check (state in ('waiting', 'confirmed', 'discarded'))`.execute(db);
}
