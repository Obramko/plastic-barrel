import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Queues on locations and printers with rows of plates (scheduler rethink spec 4, 5, 6, 8, 16.3). The
 * M2c queues go: the queue "Main" and the printers that served it. Every location gets the queues
 * Manual, Day, Night and The rest, every printer (archived ones too) its Manual queue; all of them start
 * empty, since nobody migrates orders into rows. Runs record the row they started from, printers get
 * the tick "only its own queues", and the roles and tokens that lay out work get `queues.rows`
 * (spec 11.4a). `down` drops all of it and brings back "Main" with the printers at work serving it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('queue_printers').execute();
  await db.schema.dropTable('queues').execute();

  await db.schema
    .createTable('queues')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('location_id', 'uuid', (col) => col.references('locations.id').onDelete('cascade'))
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('cascade'))
    .addColumn('preset', 'text', (col) =>
      col.check(sql`preset in ('manual', 'day', 'night', 'rest')`),
    )
    .addColumn('name', 'text')
    .addColumn('position', 'integer', (col) => col.notNull().check(sql`position >= 0`))
    .addColumn('ends', 'text', (col) =>
      col.notNull().defaultTo('any').check(sql`ends in ('any', 'here', 'away')`),
    )
    .addColumn('spool_lasts', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('queues_one_owner', sql`(location_id is null) <> (printer_id is null)`)
    .addCheckConstraint('queues_named', sql`preset is not null or name is not null`)
    .addCheckConstraint(
      'queues_manual_plain',
      sql`preset is distinct from 'manual' or (position = 0 and ends = 'any' and not spool_lasts)`,
    )
    .execute();
  await sql`create unique index queues_location_manual on queues (location_id)
    where preset = 'manual' and location_id is not null`.execute(db);
  await sql`create unique index queues_printer_manual on queues (printer_id)
    where preset = 'manual' and printer_id is not null`.execute(db);
  await sql`create index queues_location on queues (location_id, position)`.execute(db);
  await sql`create index queues_printer on queues (printer_id, position)`.execute(db);
  await describeTable(
    db,
    'queues',
    'An ordered list of rows to print on a location or a printer, with conditions (scheduler rethink spec 4, 6). A printer walks its own Manual queue, its location’s Manual queue, its other queues, then its location’s other queues.',
    {
      id: 'Identifier.',
      location_id:
        'The location the queue belongs to; null for a printer’s queue. Deleting the location deletes its queues.',
      printer_id:
        'The printer the queue belongs to; null for a location’s queue. Deleting the printer deletes its queues.',
      preset:
        'manual, day, night or rest for a queue the farm made by itself; null for a queue a person added. A manual queue is always first, has no conditions and cannot be renamed, moved or deleted.',
      name: 'The name a person gave; null shows the preset’s name in the reader’s language.',
      position:
        'The order among the queues of the same location or printer: 0 for Manual, then 1 to n with no gaps.',
      ends: 'When a plate of the queue may end: any, here (while someone is at the location, before today’s presence ends) or away (after it ends).',
      spool_lasts:
        'Whether a plate passes only when none of its spools runs out while nobody is at the location; a spool of unknown weight passes.',
      created_at: 'When the queue was added.',
    },
  );

  await db.schema
    .createTable('queue_rows')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('queue_id', 'uuid', (col) =>
      col.notNull().references('queues.id').onDelete('cascade'),
    )
    .addColumn('order_id', 'uuid', (col) => col.references('orders.id').onDelete('cascade'))
    .addColumn('group_no', 'integer', (col) => col.notNull().check(sql`group_no >= 1`))
    .addColumn('position', 'integer', (col) => col.notNull().check(sql`position >= 0`))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create index queue_rows_queue on queue_rows (queue_id, group_no, position)`.execute(db);
  await sql`create index queue_rows_order on queue_rows (order_id)`.execute(db);
  await describeTable(
    db,
    'queue_rows',
    'One thing to print in a queue: plate variants that make the same parts, a target in parts and a colour rule (scheduler rethink spec 5). Made and printing are read from the runs that carry the row, never stored.',
    {
      id: 'Identifier.',
      queue_id: 'The queue. Deleting the queue deletes its rows.',
      order_id:
        'The order the row prints for; null for a row a person added by hand. Cancelling the order removes its rows.',
      group_no:
        'The group: rows of a queue with the same number have equal priority. 1 to n with no gaps; 1 is taken first.',
      position: 'The order of the rows within a group, the last word between them.',
      created_at: 'When the row was added.',
    },
  );

  await db.schema
    .createTable('queue_row_variants')
    .addColumn('row_id', 'uuid', (col) =>
      col.notNull().references('queue_rows.id').onDelete('cascade'),
    )
    .addColumn('position', 'integer', (col) => col.notNull().check(sql`position >= 0`))
    .addColumn('plate_id', 'uuid', (col) => col.notNull().references('plates.id'))
    .addPrimaryKeyConstraint('queue_row_variants_pkey', ['row_id', 'position'])
    .addUniqueConstraint('queue_row_variants_plate', ['row_id', 'plate_id'])
    .execute();
  await sql`create index queue_row_variants_plate_idx on queue_row_variants (plate_id)`.execute(db);
  await describeTable(
    db,
    'queue_row_variants',
    'The plates of a row, each a variant (scheduler rethink spec 5.1 to 5.3). A row prints the current version of one of them; on equal terms the earlier variant wins. A plate a row names cannot be deleted.',
    {
      row_id: 'The row. Deleting the row deletes its variants.',
      position: 'The order of the variants, 0 first.',
      plate_id: 'The plate.',
    },
  );

  await db.schema
    .createTable('queue_row_targets')
    .addColumn('row_id', 'uuid', (col) =>
      col.notNull().references('queue_rows.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('count', 'integer', (col) => col.notNull().check(sql`count > 0`))
    .addPrimaryKeyConstraint('queue_row_targets_pkey', ['row_id', 'part_id'])
    .execute();
  await describeTable(
    db,
    'queue_row_targets',
    'How many of each part a row makes before it is done (scheduler rethink spec 8.1).',
    {
      row_id: 'The row. Deleting the row deletes its targets.',
      part_id: 'A part the row’s variants make.',
      count: 'The target in parts, more than 0.',
    },
  );

  await db.schema
    .createTable('queue_row_colour_rules')
    .addColumn('row_id', 'uuid', (col) =>
      col.notNull().references('queue_rows.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('role_id', 'uuid', (col) => col.notNull().references('part_roles.id'))
    .addColumn('materials', sql`text[]`)
    .addColumn('mode', 'text', (col) =>
      col.notNull().check(sql`mode in ('any', 'named', 'hex', 'filament')`),
    )
    .addColumn('values', sql`text[]`, (col) => col.notNull())
    .addColumn('mixing', 'boolean', (col) => col.notNull())
    .addPrimaryKeyConstraint('queue_row_colour_rules_pkey', ['row_id', 'role_id'])
    .addCheckConstraint(
      'queue_row_colour_rules_materials',
      sql`(mode = 'filament' and materials is null) or (mode <> 'filament' and (materials is null or cardinality(materials) > 0))`,
    )
    .execute();
  await describeTable(
    db,
    'queue_row_colour_rules',
    'The colour rule of one colour (role) of a part in a row (scheduler rethink spec 5.1, 9.3), the kind an order has. A row put into a queue from an order gets a copy of the order’s rules; a later change of the order does not change it. A colour without a rule accepts any filament of the plate’s material.',
    {
      row_id: 'The row. Deleting the row deletes its rules.',
      part_id: 'The part the colour belongs to.',
      role_id: 'The colour of the part.',
      materials:
        'The materials it accepts, compared without regard to case; null for any material, never empty. Null in the filament mode.',
      mode: 'any, named (named colour ids), hex (#rrggbb within colourMatchDeltaE) or filament (Spoolman filament ids).',
      values: 'The named colour ids, hex values or filament ids of the mode; empty for any.',
      mixing: 'Whether a print may change to a filament of another value when a spool runs out.',
    },
  );

  await sql`alter table print_runs
    add column row_id uuid references queue_rows (id) on delete set null`.execute(db);
  await sql`create index print_runs_row on print_runs (row_id) where row_id is not null`.execute(
    db,
  );
  await sql`comment on column print_runs.row_id is ${sql.lit(
    'The queue row the run started from (scheduler rethink spec 8.4); null for a run started without one. Removing the row clears it; the order the parts were for stays on the allocation lines.',
  )}`.execute(db);

  // Runs printed for an order before this migration are in its frozen count already (0125): only
  // runs that start from a row from now on add to an order's progress.
  await sql`alter table print_runs
    add column credits_orders boolean not null default false`.execute(db);
  await sql`comment on column print_runs.credits_orders is ${sql.lit(
    'Whether the parts on the run’s allocation lines add to the progress of their orders (scheduler rethink spec 8.5, 9.2): true for a run started from a queue row. False for every run from before queues and rows, whose parts the frozen count in order_made_parts holds already; their lines keep the order for history. Removing the row keeps it.',
  )}`.execute(db);

  await sql`alter table printers
    add column own_queues_only boolean not null default false`.execute(db);
  await sql`comment on column printers.own_queues_only is ${sql.lit(
    'The tick "only its own queues": the printer takes nothing from its location’s queues (scheduler rethink spec 4.5).',
  )}`.execute(db);

  await sql`insert into queues (location_id, preset, position, ends, spool_lasts)
    select locations.id, preset.name, preset.position, preset.ends, preset.spool_lasts
    from locations
    cross join (values ('manual', 0, 'any', false), ('day', 1, 'here', false),
      ('night', 2, 'away', true), ('rest', 3, 'any', false))
      as preset (name, position, ends, spool_lasts)`.execute(db);
  await sql`insert into queues (printer_id, preset, position)
    select id, 'manual', 0 from printers`.execute(db);

  // A correction of the parts made now adjusts what runs counted, so it may go below 0.
  await sql`alter table order_made_parts drop constraint order_made_parts_count_check`.execute(db);
  await sql`alter table order_made_parts add constraint order_made_parts_count_check
    check (count <> 0)`.execute(db);
  await describeTable(db, 'order_made_parts', MADE_AFTER, {
    count:
      'Parts added to what the order’s runs made: more than 0 when more is there, less than 0 when a person counted fewer than the runs did. Never 0.',
  });

  for (const table of ['roles', 'api_tokens']) {
    await sql`update ${sql.table(table)} set permissions = array_append(permissions, 'queues.rows')
      where not ('queues.rows' = any(permissions))
        and ('orders.manage' = any(permissions) or 'queues.manage' = any(permissions))`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens']) {
    await sql`update ${sql.table(table)} set permissions = array_remove(permissions, 'queues.rows')
      where 'queues.rows' = any(permissions)`.execute(db);
  }
  await sql`delete from order_made_parts where count < 0`.execute(db);
  await sql`alter table order_made_parts drop constraint order_made_parts_count_check`.execute(db);
  await sql`alter table order_made_parts add constraint order_made_parts_count_check
    check (count > 0)`.execute(db);
  await describeTable(db, 'order_made_parts', MADE_BEFORE, {
    count: 'How many good parts of it the order has, more than 0.',
  });
  await db.schema.alterTable('printers').dropColumn('own_queues_only').execute();
  await db.schema.alterTable('print_runs').dropColumn('credits_orders').execute();
  await db.schema.alterTable('print_runs').dropColumn('row_id').execute();
  await db.schema.dropTable('queue_row_colour_rules').execute();
  await db.schema.dropTable('queue_row_targets').execute();
  await db.schema.dropTable('queue_row_variants').execute();
  await db.schema.dropTable('queue_rows').execute();
  await db.schema.dropTable('queues').execute();

  await sql`create table queues (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    priority integer not null default 1,
    created_at timestamptz not null default now(),
    parts_order text not null default 'balanced_kits'
      check (parts_order in ('balanced_kits', 'part_by_part')),
    customer_id uuid references customers (id) on delete set null
  )`.execute(db);
  await sql`insert into queues (name, priority) values ('Main', 1)`.execute(db);
  await describeTable(db, 'queues', OLD_QUEUES, OLD_QUEUE_COLUMNS);
  await sql`create table queue_printers (
    queue_id uuid not null references queues (id) on delete cascade,
    printer_id uuid not null references printers (id) on delete cascade,
    constraint queue_printers_pkey primary key (queue_id, printer_id)
  )`.execute(db);
  await sql`create index queue_printers_printer_idx on queue_printers (printer_id)`.execute(db);
  await describeTable(db, 'queue_printers', OLD_SERVING, {
    queue_id: 'The queue.',
    printer_id: 'The printer that serves it.',
  });
  await sql`insert into queue_printers (queue_id, printer_id)
    select (select id from queues limit 1), id from printers where archived_at is null`.execute(db);
}

const OLD_QUEUES =
  'A queue of orders and the printers that serve it (M2c spec 3.4). Priorities run 1 to n with no gaps; a higher queue gets free stock and printers first (spec 3.3).';

const OLD_QUEUE_COLUMNS = {
  id: 'Identifier.',
  name: 'Name shown to people.',
  priority:
    "The queue's priority, 1 the highest, kept as 1 to n with no gaps; free stock goes to the higher queue first (spec 3.3).",
  created_at: 'When the queue was added.',
  parts_order:
    'How the queue spreads the parts of its orders over plates: balanced_kits (whole kits come out together) or part_by_part (one part after another).',
  customer_id:
    "The customer whose queue it is; null for a queue of everyone's work. Deleting the customer clears it.",
};

const OLD_SERVING =
  'The printers that serve a queue (M2c spec 3.4). A printer may serve several queues. An archived printer keeps its rows; the scheduler leaves it out.';

const MADE_BEFORE =
  "The parts of an order made outside its queue rows, per part (scheduler rethink spec 16.2): the count frozen from its batches when stock and batches were removed, or a person's correction. A part with no row has none.";

const MADE_AFTER =
  "The parts of an order made outside its queue rows, per part (scheduler rethink spec 9.2, 16.2): the count frozen from its batches when stock and batches were removed, adjusted by a person's corrections. The order's made parts are these plus what the runs of its rows made.";
