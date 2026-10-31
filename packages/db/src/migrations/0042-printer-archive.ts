import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('archived_at', 'timestamptz')
    .addColumn('archived_from', 'jsonb')
    .execute();
  // Active names become unique, so older farms may need the clashing ones renamed. The oldest printer
  // of a clashing group keeps its name; the n-th gets its trimmed name and " (n)", counting on past
  // any number whose name is already taken (a printer may already be called "Mittens (2)").
  await sql`do $$
    declare
      clash record;
      candidate text;
      suffix integer;
    begin
      for clash in
        select id, btrim(name) as base, n from (
          select id, name,
            row_number() over (partition by lower(btrim(name)) order by created_at, id) as n
          from printers
        ) as ranked
        where n > 1
        order by n, base, id
      loop
        suffix := clash.n;
        loop
          candidate := clash.base || ' (' || suffix || ')';
          exit when not exists (
            select 1 from printers where lower(btrim(name)) = lower(candidate) and id <> clash.id
          );
          suffix := suffix + 1;
        end loop;
        update printers set name = candidate where id = clash.id;
      end loop;
    end $$`.execute(db);
  await sql`create unique index printers_active_name_unique on printers (lower(btrim(name)))
    where archived_at is null`.execute(db);
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    archived_at: 'When the printer was archived; null while it is active.',
    archived_from:
      'Where the printer stood when it was archived, as {"placeName", "row", "column", "locationName"} ' +
      'copied at that moment (row and column 0-based, as place_row and place_column); null when it ' +
      'stood nowhere. For display only: deleting the place later changes nothing.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index printers_active_name_unique`.execute(db);
  await db.schema
    .alterTable('printers')
    .dropColumn('archived_at')
    .dropColumn('archived_from')
    .execute();
}
