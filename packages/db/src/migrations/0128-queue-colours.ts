import { type Kysely, sql } from 'kysely';

/**
 * Each queue gets a colour of its own (time bars, owner 24 November): a palette name, the colour the
 * bars drew it in until now, or any colour as `#rrggbb`. The preset queues take their preset's
 * colour; other queues take blue at an even place and pink at an odd one, as the bars alternated.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues add column colour text`.execute(db);
  await sql`update queues set colour = case preset
      when 'manual' then 'series-3'
      when 'day' then 'series-1'
      when 'night' then 'series-4'
      when 'rest' then 'series-5'
      else case when position % 2 = 0 then 'series-2' else 'series-6' end
    end`.execute(db);
  await sql`alter table queues alter column colour set not null`.execute(db);
  await sql`alter table queues add constraint queues_colour
    check (colour ~ '^(series-[1-8]|#[0-9a-f]{6})$')`.execute(db);
  await sql`comment on column queues.colour is ${sql.lit(
    'The queue’s colour on the time bars: a palette name, series-1 to series-8, which follows the web app’s tokens, or any colour as #rrggbb in lower case.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues drop column colour`.execute(db);
}
