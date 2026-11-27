import { type Kysely, sql } from 'kysely';

/**
 * A printer profile gets a mode (IDEX spec 3.2): single, or one of the copy and mirror modes of a
 * printer with two independent heads. The Orca import stored each mode as a printer model of its
 * own ("… COPY MODE", "… MIRROR MODE"); those models fold into their single-mode model once here, with
 * the rule the import follows from now on (4.1, 4.4-4.6). A profile keeps its id, so its plates,
 * slicer addresses, project links and filament profiles stay with it. `down` drops the modes and
 * leaves the folded models folded.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_profiles add column mode text not null default 'single'
    constraint printer_profiles_mode check (mode in ('single', 'copy', 'mirror'))`.execute(db);
  await sql`comment on column printer_profiles.mode is ${sql.lit(
    'How the printer prints with the profile: single, or copy or mirror for the two heads of an IDEX printer printing at once. A printer’s own profile is single; it also prints the copy and mirror profiles of its model with the same nozzles.',
  )}`.execute(db);

  const pairs = await sql<{ mode_id: string; single_id: string; mode: string }>`
    select mode_model.id as mode_id, single_model.id as single_id,
      case when lower(mode_model.name) = lower(single_model.name) || ' copy mode'
        then 'copy' else 'mirror' end as mode
    from printer_models mode_model
    join printer_models single_model
      on single_model.source = mode_model.source
      and single_model.vendor = mode_model.vendor
      and lower(mode_model.name) in (lower(single_model.name) || ' copy mode',
        lower(single_model.name) || ' mirror mode')
    where mode_model.source = 'orca'
    order by mode_model.name`.execute(db);
  for (const pair of pairs.rows) await fold(db, pair.mode_id, pair.single_id, pair.mode);
}

async function fold(
  db: Kysely<unknown>,
  modeId: string,
  singleId: string,
  mode: string,
): Promise<void> {
  // The profile takes the mode model's bed as its own unless it has one, and keeps the mode model's
  // Orca name in its source reference, so uploads naming it still find the profile (4.7).
  await sql`update printer_profiles profile set
      model_id = ${singleId},
      mode = ${mode},
      bed_polygon = case when profile.bed_polygon is null then model.bed_polygon
        else profile.bed_polygon end,
      bed_exclude = case when profile.bed_polygon is null then model.bed_exclude
        else profile.bed_exclude end,
      max_height = case when profile.bed_polygon is null then model.max_height
        else profile.max_height end,
      source_ref = coalesce(profile.source_ref, '{}'::jsonb)
        || jsonb_build_object('model', coalesce(model.source_ref->>'model', model.name))
    from printer_models model
    where model.id = ${modeId} and profile.model_id = ${modeId}`.execute(db);
  // A printer's profile is single (3.3): one on a folded profile goes to the single profile of the
  // same nozzles, or keeps its profile when there is none (4.5).
  await sql`update printers set profile_id = target.id
    from printer_profiles moved, lateral (
      select candidate.id from printer_profiles candidate
      where candidate.model_id = ${singleId} and candidate.mode = 'single'
        and candidate.variant is not distinct from moved.variant
        and candidate.nozzle_diameters = moved.nozzle_diameters
      order by candidate.name, candidate.id limit 1
    ) target
    where printers.profile_id = moved.id and moved.model_id = ${singleId}
      and moved.mode <> 'single'`.execute(db);
  await sql`update light_descriptors set model_id = ${singleId}
    where model_id = ${modeId}
      and not exists (select 1 from light_descriptors own where own.model_id = ${singleId})`.execute(
    db,
  );
  await sql`update setting_values set target_id = ${singleId}
    where level = 'model' and target_id = ${modeId}
      and not exists (select 1 from setting_values own
        where own.level = 'model' and own.target_id = ${singleId})`.execute(db);
  await sql`delete from setting_values where level = 'model' and target_id = ${modeId}`.execute(db);
  // The picture's use goes; the hourly cleanup removes a file nothing else shows.
  await sql`delete from file_usage
    where consumer = 'printer_model' and ref_id = ${modeId}::text`.execute(db);
  await sql`delete from printer_models where id = ${modeId}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table printer_profiles drop column mode`.execute(db);
}
