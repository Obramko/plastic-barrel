import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('print_blocks')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('scope_kind', 'text', (col) =>
      col.notNull().check(sql`scope_kind in ('farm', 'location', 'place', 'printer')`),
    )
    // No foreign key: it points at a different table for each scope_kind.
    .addColumn('scope_id', 'uuid')
    .addColumn('note', 'text', (col) => col.notNull())
    .addColumn('timing_kind', 'text', (col) =>
      col.notNull().check(sql`timing_kind in ('once', 'weekly')`),
    )
    .addColumn('once_from', 'timestamptz')
    .addColumn('once_until', 'timestamptz')
    .addColumn('weekly', 'jsonb')
    .addColumn('overrun_min', 'integer', (col) => col.notNull().check(sql`overrun_min >= 0`))
    .addColumn('preheat_before_end_min', 'integer', (col) =>
      col.notNull().check(sql`preheat_before_end_min >= 0`),
    )
    .addColumn('auto_start_after', 'boolean', (col) => col.notNull())
    .addColumn('measurements_allowed', 'boolean', (col) => col.notNull())
    .addColumn('announce', 'jsonb', (col) => col.notNull())
    .addColumn('set_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('set_by', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addColumn('lifted_at', 'timestamptz')
    .addColumn('lifted_by', 'text')
    .addCheckConstraint('print_blocks_scope_check', sql`(scope_kind = 'farm') = (scope_id is null)`)
    .addCheckConstraint(
      'print_blocks_timing_check',
      sql`(timing_kind = 'weekly') = (weekly is not null)
        and (timing_kind = 'once' or (once_from is null and once_until is null))`,
    )
    .execute();
  await sql`create index print_blocks_open_idx on print_blocks (scope_kind, scope_id)
    where lifted_at is null`.execute(db);
  await sql`create index print_blocks_created_idx on print_blocks (created_at desc)`.execute(db);
  await describeTable(
    db,
    'print_blocks',
    'A window in which no new print starts, set on the farm, a location, a place or one printer (scheduler spec 5). Lifting a block keeps the row, so the history shows who set and lifted what.',
    {
      id: 'Identifier.',
      scope_kind: 'Where the block applies: farm, location, place or printer.',
      scope_id:
        'The location, place or printer the block is on; null for the whole farm. It has no foreign key: deleting a place or a printer with an open block is refused, and deleting a location lifts its blocks.',
      note: 'Why, in the author\'s words, such as "neighbours sleep". People read it; the scheduler never does.',
      timing_kind:
        'once (one span, from once_from until once_until) or weekly (stretches every week).',
      once_from: 'Start of a one-off block; null means "already in force". Null for weekly ones.',
      once_until:
        'End of a one-off block; null means "until someone lifts it". Null for weekly ones.',
      weekly:
        'For a weekly block, an array of stretches, each with day (ISO weekday, 1 is Monday), from and to (local "HH:MM"; a to at or before from ends the next day); null for one-off ones.',
      overrun_min:
        'A print may still run this many minutes after the window begins; 0 means prints end before it.',
      preheat_before_end_min:
        'Pre-heat may begin this many minutes before the window ends; 0 means no pre-heat inside the window.',
      auto_start_after:
        'Whether the scheduler starts reserved prints by itself when the window ends; false waits for a start confirmation.',
      measurements_allowed: 'Whether an automatic bed measurement may run inside the window.',
      announce:
        'Whom the author told when they set, changed or lifted the block: recipients (nobody, on_shift, location, admins or userIds) and groupChats.',
      set_by_id: 'Who set or last changed the block; null once that account is deleted.',
      set_by: 'Their username at the time.',
      created_at: 'When the block was created.',
      updated_at: 'When the block was last changed or lifted.',
      lifted_at: 'When someone lifted the block; null while it is in force or scheduled.',
      lifted_by: 'Who lifted it, as a username; null while it is not lifted.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('print_blocks').execute();
}
