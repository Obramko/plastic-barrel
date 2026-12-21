import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * A named colour knows its other words, such as the same colour in another language, so colour
 * suggestions can find it in filament names (colour suggestions spec, "Named colours get other
 * names").
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table named_colours add column other_names text[] not null default '{}'`.execute(
    db,
  );
  await describeTable(
    db,
    'named_colours',
    'A farm-wide colour name such as "black with glitter" (M2a spec 2.4). Colour rules name it; its Spoolman filaments are in colour_filaments.',
    {
      hex: 'A colour to show it with, as #rrggbb in lower case; null for none. Colour suggestions measure filaments against it.',
      other_names:
        'Other words that mean exactly this colour, such as the same word in another language. Colour suggestions look for them in filament names. A word belongs to one named colour, as a name or here.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table named_colours drop column other_names`.execute(db);
}
