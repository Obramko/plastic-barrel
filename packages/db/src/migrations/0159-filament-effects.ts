import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The effects a farm starts with, and the words that find each in a filament's name. */
const BUILTIN: Record<string, string[]> = {
  matte: ['matte', 'matt', 'матовий'],
  silk: ['silk', 'satin', 'шовковий', 'шовк'],
  transparent: ['transparent', 'translucent', 'clear', 'прозорий', 'напівпрозорий'],
  glitter: ['glitter', 'sparkle', 'galaxy', 'magic', 'з блискітками', 'блискітки'],
  glow: ['glow', 'glowing', 'світний'],
  neon: ['neon', 'fluorescent', 'неоновий', 'флуоресцентний'],
  metallic: ['metallic', 'metal', 'металік'],
  wood: ['wood', 'дерев’яний'],
  marble: ['marble', 'granite', 'мармуровий', 'мармур', 'граніт'],
  chameleon: ['chameleon', 'shifting', 'хамелеон'],
  pearl: ['pearl', 'перламутровий', 'перламутр'],
  thermochromic: ['thermochromic', 'термохромний'],
};

/**
 * A filament has an effect besides its colour, and a colour rule can ask for effects (filament
 * effects spec). Every rule that exists takes any effect, as before.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('filament_effects')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('builtin', 'text', (col) => col.unique())
    .addColumn('name', 'text')
    .addColumn('other_names', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('filament_effects_named', sql`builtin is not null or name is not null`)
    .execute();
  await describeTable(
    db,
    'filament_effects',
    'What a filament has besides its colour, such as matte or glow. Colour rules name it; its Spoolman filaments are in effect_filaments.',
    {
      id: 'Identifier.',
      builtin:
        'Which of the effects every farm starts with it is, such as matte; null for one a person added.',
      name: 'The name a person gave; null shows the built-in name in the reader’s language.',
      other_names:
        'Other words that mean this effect. Suggestions look for them in filament names. A word belongs to one effect, as a name or here.',
      created_at: 'When the effect was added.',
    },
  );
  for (const [builtin, words] of Object.entries(BUILTIN)) {
    await sql`insert into filament_effects (builtin, other_names) values (${builtin}, ${words})
      `.execute(db);
  }

  await db.schema
    .createTable('effect_filaments')
    .addColumn('filament_id', 'text', (col) => col.primaryKey())
    .addColumn('effect_id', 'uuid', (col) =>
      col.references('filament_effects.id').onDelete('cascade'),
    )
    .execute();
  await describeTable(
    db,
    'effect_filaments',
    'What a person said about the effect of a Spoolman filament. A filament without a row is not marked, which colour rules read as ordinary.',
    {
      filament_id: "The filament's id in the farm's Spoolman.",
      effect_id:
        'The effect; null when a person called the filament ordinary, so suggestions leave it alone. Deleting the effect deletes the row.',
    },
  );

  for (const table of ['order_colour_rules', 'queue_row_colour_rules']) {
    await sql`alter table ${sql.table(table)} add column effects text[]`.execute(db);
    await sql`comment on column ${sql.table(table)}.effects is ${sql.lit(
      'The effects a filament may have: ids of filament_effects, and `ordinary` for filaments without one; null for any effect.',
    )}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['order_colour_rules', 'queue_row_colour_rules']) {
    await sql`alter table ${sql.table(table)} drop column effects`.execute(db);
  }
  await db.schema.dropTable('effect_filaments').execute();
  await db.schema.dropTable('filament_effects').execute();
}
