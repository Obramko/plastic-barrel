import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const KINDS = sql.raw("'rack', 'table', 'floor'");
/** The largest number of rows or columns a place has; keeps a typo from producing a huge layout. */
const MAX_SIZE = 20;

/** Where a migration reports what it could not carry over; the server passes its log. */
export type MigrationWarn = (message: string) => void;

/**
 * Says which printers lose their old shelf position, by the same rules the update below applies:
 * a position past the size limit, or a cell an earlier printer already holds.
 */
async function warnDropped(db: Kysely<unknown>, warn: MigrationWarn): Promise<void> {
  const positioned = await sql<{ name: string; grid_x: number; grid_y: number }>`
    select name, grid_x, grid_y from printers
    where grid_x is not null and grid_y is not null
    order by created_at, id
  `.execute(db);
  const holders = new Map<string, string>();
  for (const printer of positioned.rows) {
    const cell = `grid_x ${printer.grid_x}, grid_y ${printer.grid_y}`;
    const lost = `Migration 0005-places: printer "${printer.name}" lost its place`;
    const again = 'Place it again in Edit farm.';
    if (printer.grid_x >= MAX_SIZE || printer.grid_y >= MAX_SIZE) {
      warn(`${lost}: its old cell (${cell}) is past the ${MAX_SIZE} × ${MAX_SIZE} limit. ${again}`);
      continue;
    }
    const holder = holders.get(cell);
    if (holder === undefined) holders.set(cell, printer.name);
    else warn(`${lost}: ${holder} already stands in its old cell (${cell}). ${again}`);
  }
}

export async function up(db: Kysely<unknown>, warn: MigrationWarn = () => {}): Promise<void> {
  await db.schema
    .createTable('places')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in (${KINDS})`))
    .addColumn('rows', 'integer', (col) =>
      col.notNull().check(sql`rows between 1 and ${sql.lit(MAX_SIZE)}`),
    )
    .addColumn('columns', 'integer', (col) =>
      col.notNull().check(sql`columns between 1 and ${sql.lit(MAX_SIZE)}`),
    )
    .addColumn('sort', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .alterTable('printers')
    .addColumn('place_id', 'uuid', (col) => col.references('places.id').onDelete('set null'))
    .addColumn('place_row', 'integer', (col) => col.check(sql`place_row >= 0`))
    .addColumn('place_column', 'integer', (col) => col.check(sql`place_column >= 0`))
    .execute();
  await db.schema
    .alterTable('printers')
    .addCheckConstraint(
      'printers_place_cell',
      sql`(place_row is null) = (place_column is null) and (place_id is null or place_row is not null)`,
    )
    .execute();
  await db.schema
    .alterTable('printers')
    .addUniqueConstraint('printers_place_cell_unique', ['place_id', 'place_row', 'place_column'])
    .execute();

  await describeTable(
    db,
    'places',
    'A named spot where printers stand: a rack, a table or the floor, with a grid of cells.',
    {
      id: 'Place id.',
      name: 'Display name, for example `Central table`.',
      kind: 'How the place is drawn: `rack`, `table` or `floor`.',
      rows: 'Number of rows in the grid, 1 to 20.',
      columns: 'Number of columns in the grid, 1 to 20.',
      sort: 'Order of the place in lists; lower comes first.',
      created_at: 'When the place was added.',
    },
  );
  await describeTable(db, 'printers', 'A printer the farm manages, reached through one adapter.', {
    place_id: 'The place the printer stands in; null when it has none.',
    place_row: 'Row of the printer’s cell in its place, counted from 0.',
    place_column: 'Column of the printer’s cell in its place, counted from 0.',
  });

  // The old single shelf becomes one place. Positions past the new size limit, and the second of two
  // printers that shared a cell, lose their place rather than block the migration; each one is
  // reported.
  await warnDropped(db, warn);
  await sql`
    with positioned as (
      select id, grid_x, grid_y,
             row_number() over (partition by grid_x, grid_y order by created_at, id) as nth
      from printers
      where grid_x is not null and grid_y is not null
        and grid_x < ${sql.lit(MAX_SIZE)} and grid_y < ${sql.lit(MAX_SIZE)}
    ),
    rack as (
      insert into places (name, kind, rows, columns, sort)
      select 'Rack', 'rack', max(grid_y) + 1, max(grid_x) + 1, 0
      from positioned
      having count(*) > 0
      returning id
    )
    update printers
    set place_id = rack.id, place_row = positioned.grid_y, place_column = positioned.grid_x
    from positioned, rack
    where printers.id = positioned.id and positioned.nth = 1
  `.execute(db);

  await db.schema.alterTable('printers').dropColumn('grid_x').dropColumn('grid_y').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('grid_x', 'integer')
    .addColumn('grid_y', 'integer')
    .execute();
  await sql`comment on column printers.grid_x is 'Column on the location shelf grid.'`.execute(db);
  await sql`comment on column printers.grid_y is 'Row on the location shelf grid.'`.execute(db);
  await sql`update printers set grid_x = place_column, grid_y = place_row where place_id is not null`.execute(
    db,
  );
  await sql`
    alter table printers
      drop constraint printers_place_cell_unique,
      drop constraint printers_place_cell,
      drop column place_id,
      drop column place_row,
      drop column place_column
  `.execute(db);
  await db.schema.dropTable('places').execute();
}
