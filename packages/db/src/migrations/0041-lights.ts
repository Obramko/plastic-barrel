import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const KINDS = sql`kind in ('klipper_pin', 'klipper_led', 'klipper_macro', 'moonraker_power', 'moonraker_wled', 'wled_http')`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('light_descriptors')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('model_id', 'uuid', (col) => col.references('printer_models.id').onDelete('cascade'))
    .addColumn('profile_id', 'uuid', (col) =>
      col.references('printer_profiles.id').onDelete('cascade'),
    )
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('cascade'))
    .addColumn('position', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(KINDS))
    .addColumn('params', 'jsonb', (col) => col.notNull())
    .addColumn('cameras', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('disabled', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('tuning', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .addCheckConstraint(
      'light_descriptors_one_owner',
      sql`num_nonnulls(model_id, profile_id, printer_id) = 1`,
    )
    .execute();
  await sql`create unique index light_descriptors_owner_name on light_descriptors (coalesce(model_id, profile_id, printer_id), name)`.execute(
    db,
  );
  await describeTable(
    db,
    'light_descriptors',
    "A light of a printer as a printer model, a printer profile or one printer describes it (camera light spec, section 2). A printer's lights are worked out when used: the model's, then the profile's, then the printer's own, by name, the later one replacing the earlier.",
    {
      id: 'Identifier.',
      model_id:
        'The printer model that describes the light, for every printer of it; exactly one of model_id, profile_id and printer_id is set. Deleting the model deletes it.',
      profile_id:
        'The printer profile that describes the light, replacing or switching off a model light of the same name. Deleting the profile deletes it.',
      printer_id: 'The one printer that describes the light. Deleting the printer deletes it.',
      position: 'The order of the light among the lights of its owner, from 0.',
      name: 'Unique per owner, such as "Head"; a later level with the same name replaces the light.',
      kind: 'How the light is switched: klipper_pin, klipper_led, klipper_macro, moonraker_power, moonraker_wled or wled_http.',
      params:
        'What the kind needs, such as {"pin": "case_light"} or {"onMacro": "LIGHTS_ON", "offMacro": "LIGHTS_OFF"}.',
      cameras: "The printer's cameras the light lights, by camera name; empty for all of them.",
      disabled:
        'True to switch off, on a profile or a printer, a light of the same name from a level above.',
      tuning:
        "The light's own turn-on delay, off grace, who controls it and level, which win over the printer's settings; {} for none.",
    },
  );

  await db.schema
    .createTable('shared_lights')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull().unique())
    .addColumn('kind', 'text', (col) => col.notNull().check(KINDS))
    .addColumn('params', 'jsonb', (col) => col.notNull())
    .addColumn('cameras', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('tuning', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('driving_printer_id', 'uuid', (col) =>
      col.references('printers.id').onDelete('set null'),
    )
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'shared_lights',
    'One physical light that several printers use, such as a lamp over a table (camera light spec, section 2).',
    {
      id: 'Identifier; also the light id the lease engine and the modes use.',
      name: 'Name shown to people, unique, such as "Rack strip".',
      kind: 'How the light is switched, as in light_descriptors.kind.',
      params: 'What the kind needs, such as {"address": "192.168.1.20"} for WLED over HTTP.',
      cameras: 'The cameras of its printers it lights, by camera name; empty for all of them.',
      tuning:
        "Its turn-on delay, off grace, who controls it and level; a shared light has no printer whose settings it could take, so the farm's apply where it has none.",
      driving_printer_id:
        'The printer whose Moonraker switches it; null for WLED over HTTP, which the server reaches itself. Deleting the printer clears it, and the light stops working until another is chosen.',
      created_at: 'When the light was added.',
    },
  );

  await db.schema
    .createTable('shared_light_printers')
    .addColumn('light_id', 'uuid', (col) =>
      col.notNull().references('shared_lights.id').onDelete('cascade'),
    )
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addPrimaryKeyConstraint('shared_light_printers_pkey', ['light_id', 'printer_id'])
    .execute();
  await describeTable(
    db,
    'shared_light_printers',
    'The printers a shared light serves: looking at a camera of any of them turns it on.',
    {
      light_id: 'The shared light. Deleting it deletes these rows.',
      printer_id: 'A printer it serves. Deleting the printer deletes the row.',
    },
  );

  await db.schema
    .createTable('light_modes')
    .addColumn('light_id', 'text', (col) => col.primaryKey())
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('cascade'))
    .addColumn('shared_light_id', 'uuid', (col) =>
      col.references('shared_lights.id').onDelete('cascade'),
    )
    .addColumn('mode', 'text', (col) => col.notNull().check(sql`mode in ('on', 'off')`))
    .addColumn('level', 'jsonb')
    .addColumn('changed_at', 'timestamptz', (col) => col.notNull())
    .addColumn('changed_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addCheckConstraint('light_modes_one_owner', sql`num_nonnulls(printer_id, shared_light_id) = 1`)
    .execute();
  await describeTable(
    db,
    'light_modes',
    'A light someone put in a manual mode (camera light spec, section 5). A light without a row is in auto. Leases and whether a light is on live in memory only.',
    {
      light_id:
        'The light: "<printer id>:<light name>" for a light of one printer, the shared light id for a shared one.',
      printer_id:
        'The printer of an own light; deleting the printer deletes the row. Exactly one of printer_id and shared_light_id is set.',
      shared_light_id: 'The shared light; deleting it deletes the row.',
      mode: 'on or off, set by hand; it does not expire.',
      level:
        'The brightness (1-100) and colour (#rrggbb, or null for white) set by hand for mode on; null to use the settings.',
      changed_at: 'When the mode was set.',
      changed_by: 'Who set it; null once that user is deleted.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('light_modes').execute();
  await db.schema.dropTable('shared_light_printers').execute();
  await db.schema.dropTable('shared_lights').execute();
  await db.schema.dropTable('light_descriptors').execute();
}
