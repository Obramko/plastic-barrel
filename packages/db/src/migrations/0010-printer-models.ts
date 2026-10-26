import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TECHNOLOGIES = sql.raw("'fff', 'fgf'");
const MEDIA_TYPES = sql.raw("'image/png', 'image/jpeg', 'image/webp'");
const SOURCE_REF =
  'Where the row came from in its source: for Orca Slicer the vendor, file path, release, commit and the file’s Git blob SHA; null for one entered by hand.';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('images')
    .addColumn('id', 'text', (col) => col.primaryKey().check(sql`id ~ '^[0-9a-f]{64}$'`))
    .addColumn('media_type', 'text', (col) =>
      col.notNull().check(sql`media_type in (${MEDIA_TYPES})`),
    )
    .addColumn('bytes', 'bytea', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .createTable('printer_models')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('vendor', 'text', (col) => col.notNull())
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('technology', 'text', (col) =>
      col.notNull().defaultTo('fff').check(sql`technology in (${TECHNOLOGIES})`),
    )
    .addColumn('variants', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('bed_polygon', 'jsonb', (col) => col.notNull())
    .addColumn('bed_exclude', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'`))
    .addColumn('max_height', 'double precision', (col) => col.notNull().check(sql`max_height > 0`))
    .addColumn('image_id', 'text', (col) => col.references('images.id').onDelete('restrict'))
    .addColumn('source', 'text')
    .addColumn('source_key', 'text')
    .addColumn('source_ref', 'jsonb')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('printer_models_source', sql`(source is null) = (source_key is null)`)
    .addUniqueConstraint('printer_models_source_unique', ['source', 'source_key'])
    .execute();

  await db.schema
    .createTable('printer_profiles')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('model_id', 'uuid', (col) =>
      col.notNull().references('printer_models.id').onDelete('cascade'),
    )
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('variant', 'text')
    .addColumn('nozzle_diameters', sql`double precision[]`, (col) =>
      col.notNull().defaultTo(sql`'{}'`),
    )
    .addColumn('nozzle_type', 'text')
    .addColumn('gcode_flavor', 'text')
    .addColumn('bed_polygon', 'jsonb')
    .addColumn('bed_exclude', 'jsonb')
    .addColumn('max_height', 'double precision', (col) => col.check(sql`max_height > 0`))
    .addColumn('source', 'text')
    .addColumn('source_key', 'text')
    .addColumn('source_ref', 'jsonb')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('printer_profiles_source', sql`(source is null) = (source_key is null)`)
    .addCheckConstraint(
      'printer_profiles_bed',
      sql`(bed_polygon is null) = (max_height is null) and (bed_polygon is not null or bed_exclude is null)`,
    )
    .addUniqueConstraint('printer_profiles_source_unique', ['source', 'source_key'])
    .execute();
  await db.schema
    .createIndex('printer_profiles_model_idx')
    .on('printer_profiles')
    .column('model_id')
    .execute();

  await db.schema
    .alterTable('printers')
    .addColumn('profile_id', 'uuid', (col) =>
      col.references('printer_profiles.id').onDelete('restrict'),
    )
    .addColumn('image_id', 'text', (col) => col.references('images.id').onDelete('restrict'))
    .execute();

  await db.schema
    .createTable('farm_secrets')
    .addColumn('key', 'text', (col) => col.primaryKey())
    .addColumn('value_encrypted', 'text', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .execute();

  await describeTable(
    db,
    'images',
    'Pictures the manager serves itself: model pictures and printer photos, stored once per content.',
    {
      id: 'SHA-256 of the bytes, in lower-case hex; the image’s address.',
      media_type: '`image/png`, `image/jpeg` or `image/webp`, checked against the bytes.',
      bytes: 'The picture as it was imported or uploaded, never re-encoded.',
      created_at: 'When the picture was first stored.',
    },
  );
  await describeTable(
    db,
    'printer_models',
    'A kind of printer as its maker sells it, entered by hand or imported from a printer database.',
    {
      id: 'Model id.',
      vendor: 'Who makes it, for example `Whiskers Works`.',
      name: 'Model name as its source writes it, for example `Whiskers Works Mittens 220`.',
      technology: '`fff` for filament, `fgf` for pellets.',
      variants: 'Nozzle variants the model comes with, for example `{0.4,0.6}`.',
      bed_polygon:
        'Printable bed outline as `[[x, y], …]` in G-code millimetres; shape and size follow from it.',
      bed_exclude: 'An outline inside the bed that must stay empty, `[]` for none.',
      max_height: 'Tallest print, in millimetres.',
      image_id: 'The model’s picture; null for none.',
      source: 'Printer database it came from, for example `orca`; null for one entered by hand.',
      source_key:
        'Stable id within the source, for example `Whiskers Works/Whiskers Works Mittens 220`.',
      source_ref: SOURCE_REF,
      created_at: 'When the model was added.',
      updated_at: 'When the model was last changed, by hand or by an import.',
    },
  );
  await describeTable(
    db,
    'printer_profiles',
    'One way a model is set up on the farm, usually one nozzle; printers have a profile.',
    {
      id: 'Profile id.',
      model_id: 'The model; deleting it deletes its profiles unless a printer uses one.',
      name: 'Display name, for example `Whiskers Works Mittens 220 0.4 nozzle`.',
      variant:
        'Nozzle variant as the source names it, for example `0.4` or `0.8HF`; null for none.',
      nozzle_diameters: 'Nozzle diameter of each extruder, in millimetres.',
      nozzle_type: 'Nozzle material, for example `hardened_steel`; null when unknown.',
      gcode_flavor: 'G-code dialect the slicer writes, for example `klipper`; null when unknown.',
      bed_polygon: 'Own bed outline when it differs from the model’s; null for the model’s bed.',
      bed_exclude: 'Own excluded outline, set with `bed_polygon`; null with it.',
      max_height: 'Own tallest print, set with `bed_polygon`; null with it.',
      source: 'Printer database it came from, for example `orca`; null for one entered by hand.',
      source_key:
        'Stable id within the source, for example `Whiskers Works/Whiskers Works Mittens 220 0.4 nozzle`.',
      source_ref: SOURCE_REF,
      created_at: 'When the profile was added.',
    },
  );
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    profile_id: 'The printer’s profile; null for none. A profile in use cannot be deleted.',
    image_id: 'A photo uploaded for this printer; null shows its model’s picture.',
  });
  await describeTable(
    db,
    'farm_secrets',
    'Credentials the farm uses to reach outside services, such as a GitHub token.',
    {
      key: 'What the secret is for, for example `github_token`.',
      value_encrypted:
        'The secret encrypted with AES-256-GCM (`PB_SECRET_KEY`); never returned by the API.',
      updated_at: 'When the secret was last set.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('farm_secrets').execute();
  await db.schema.alterTable('printers').dropColumn('profile_id').dropColumn('image_id').execute();
  await db.schema.dropTable('printer_profiles').execute();
  await db.schema.dropTable('printer_models').execute();
  await db.schema.dropTable('images').execute();
}
