import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The old scheduler goes (scheduler rethink spec 15.1, 16.1): its reservations, people's picks of a
 * next plate and its decision log. The farm's backup keeps their rows; `down` brings the tables back
 * empty, as migrations 0090, 0091 and 0094 made them. A stored `schedulerMode` of `on` or `shadow`
 * becomes `off` on every level (16.4); `down` leaves it `off`. The history of switches keeps them.
 * Plates lose their hassle level; `down` brings the column back with every plate `normal`, as
 * migration 0088 made it. Free hours and the presence changes `free` and `busy` go too; `down`
 * brings the columns back empty and allows the two kinds again, as migrations 0088 and 0114 did.
 * The stored values of the settings only the old engine read go from every level they are kept at,
 * with the deadline warnings and their notifications (spec 9.5); `down` leaves them out, so their
 * defaults apply. Day exceptions lose their avoid-runouts tick; `down` brings the column back with
 * every day unticked, as migration 0033 made it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('scheduler_reservations').execute();
  await db.schema.dropTable('scheduler_person_picks').execute();
  await db.schema.dropTable('scheduler_decision_log').execute();
  await sql`update farm_settings set value = '"off"', updated_at = now()
    where key = 'schedulerMode' and value in ('"on"', '"shadow"')`.execute(db);
  await sql`update user_settings set value = '"off"'
    where key = 'schedulerMode' and value in ('"on"', '"shadow"')`.execute(db);
  await sql`update setting_values set value = '"off"', updated_at = now()
    where key = 'schedulerMode' and value in ('"on"', '"shadow"')`.execute(db);
  await db.schema.alterTable('plates').dropColumn('hassle').execute();
  await removeFreeTime(db);
  await removeSettings(db, OLD_SETTINGS);
  await sql`delete from notifications where kind = 'deadline_at_risk'`.execute(db);
  await db.schema.alterTable('schedule_exceptions').dropColumn('avoid_runouts').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await addAvoidRunouts(db);
  await addFreeTime(db);
  await addHassle(db);
  await createReservations(db);
  await createDecisionLog(db);
  await createPersonPicks(db);
}

/** The settings only the old engine read (scheduler rethink spec 15.1). */
const OLD_SETTINGS = [
  'swapThresholdMin',
  'swapStrategy',
  'reservationMinSavingMin',
  'runoutPolicy',
  'visitCostMin',
  'deadlineWarningLeadH',
  'deadlineMarginPct',
];

/** Deletes the stored values of `keys` for the farm, every person and every other level. */
async function removeSettings(db: Kysely<unknown>, keys: string[]): Promise<void> {
  for (const table of ['farm_settings', 'user_settings', 'setting_values']) {
    await sql`delete from ${sql.table(table)} where key = any(${keys})`.execute(db);
  }
}

const FREE_HOURS =
  'Array of hours that repeat every week in which whoever the schedule belongs to has time for hassle plates (scheduler spec 17.4), each with days (ISO weekdays, 1 is Monday), from and to (local "HH:MM", to later than from). They mark the weekly stretches on those days and add no presence.';

async function removeFreeTime(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema.alterTable(table).dropColumn('free_hours').execute();
  }
  await sql`delete from presence_changes where kind in ('free', 'busy')`.execute(db);
  await sql`alter table presence_changes drop constraint presence_changes_kind_check`.execute(db);
  await sql`alter table presence_changes add constraint presence_changes_kind_check
    check (kind in ('stay_until', 'leave_at', 'not_coming', 'coming'))`.execute(db);
  await describeTable(
    db,
    'presence_changes',
    'Changes of presence announced during the day (scheduler spec 4.2): "I stay until 23:00", "I leave at 18:00", "nobody tomorrow", "I come at 14:00". Old ones are pruned.',
    {
      kind: 'stay_until, leave_at, not_coming or coming.',
      at: 'The time for stay_until (until when) and leave_at (when they leave); null for the others.',
      from_at: 'Start of the span for not_coming and coming; null for the others.',
      to_at: 'End of the span for not_coming and coming; null for the others.',
    },
  );
}

async function addFreeTime(db: Kysely<unknown>): Promise<void> {
  for (const table of ['person_schedules', 'location_hours']) {
    await db.schema
      .alterTable(table)
      .addColumn('free_hours', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
      .execute();
    await sql`comment on column ${sql.ref(`${table}.free_hours`)} is ${sql.lit(FREE_HOURS)}`.execute(
      db,
    );
  }
  await sql`alter table presence_changes drop constraint presence_changes_kind_check`.execute(db);
  await sql`alter table presence_changes add constraint presence_changes_kind_check
    check (kind in ('stay_until', 'leave_at', 'not_coming', 'coming', 'free', 'busy'))`.execute(db);
  await describeTable(
    db,
    'presence_changes',
    'Changes of presence announced during the day (scheduler spec 4.2): "I stay until 23:00", "I leave at 18:00", "nobody tomorrow", "I come at 14:00", and "I have time until 14:00" or "busy" (spec 17.4). Old ones are pruned.',
    {
      kind: 'stay_until, leave_at, not_coming, coming, free or busy. free and busy only mark whether the person has time for hassle plates; they do not change presence.',
      at: 'The time for stay_until (until when), leave_at (when they leave) and busy (from when); null for the others.',
      from_at: 'Start of the span for not_coming, coming and free; null for the others.',
      to_at: 'End of the span for not_coming, coming and free; null for the others.',
    },
  );
}

async function addAvoidRunouts(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('schedule_exceptions')
    .addColumn('avoid_runouts', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await sql`comment on column schedule_exceptions.avoid_runouts is ${sql.lit(
    'On a location row: whether prints are planned to avoid running out of staffed time that day. Not read on a person row.',
  )}`.execute(db);
}

async function addHassle(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('plates')
    .addColumn('hassle', 'text', (col) =>
      col.notNull().defaultTo('normal').check(sql`hassle in ('calm', 'normal', 'hassle')`),
    )
    .execute();
  await sql`comment on column plates.hassle is ${sql.lit(
    "How much of a person's attention a print takes (scheduler spec 17.3): calm, normal or hassle. Hassle plates need someone to come often or to pick off and sort many parts; the scheduler gives them to people who said they have time.",
  )}`.execute(db);
}

async function createReservations(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_reservations')
    .addColumn('printer_id', 'uuid', (col) =>
      col.primaryKey().references('printers.id').onDelete('cascade'),
    )
    .addColumn('plate_id', 'uuid', (col) => col.notNull().references('plates.id'))
    .addColumn('plate_version_id', 'uuid', (col) => col.notNull().references('plate_versions.id'))
    .addColumn('order_id', 'uuid', (col) =>
      col.notNull().references('orders.id').onDelete('cascade'),
    )
    .addColumn('allocation', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(allocation) = 'array'`),
    )
    .addColumn('heat_at', 'timestamptz', (col) => col.notNull())
    .addColumn('print_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ends_at', 'timestamptz', (col) => col.notNull())
    .addColumn('awaits_confirmation', 'boolean', (col) => col.notNull())
    .addColumn('confirmed_at', 'timestamptz')
    .addColumn('confirmed_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('confirmed_by_name', 'text')
    .addColumn('frozen', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('preheat_sent_at', 'timestamptz')
    .addColumn('decision', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(decision) = 'object'`),
    )
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'scheduler_reservations',
    "A start the scheduler chose and keeps from one decision run to the next (scheduler spec 3.5), at most one per printer. It has an order and no batch: the printer's run gets its batches when it opens (M2b spec 11.1).",
    {
      printer_id: 'The printer; deleting it deletes the reservation.',
      plate_id: 'The plate to print.',
      plate_version_id: 'The plate version to print.',
      order_id:
        "The lead order: the one that set the plate's rank (scheduler spec 9.6). Deleting the order deletes the reservation.",
      allocation:
        "Who gets the plate's parts, lead order first (scheduler spec 9.5): [{orderId, parts: {partId: count}}], only orders that get at least one part.",
      heat_at: 'When pre-heat begins.',
      print_at: 'When the print begins, after pre-heat and the start mesh.',
      ends_at: 'When the print is expected to end.',
      awaits_confirmation:
        'The start waits for a person to confirm it: after a print block that does not start by itself, or for a reason of the plate (M2a plan R24).',
      confirmed_at: 'When someone confirmed the start; null before.',
      confirmed_by_id: 'Who confirmed it; null before, and once that account is deleted.',
      confirmed_by_name: 'Their username at the time; null before a confirmation.',
      frozen:
        'A confirmation froze the plate: a better choice later only gives a hint, it does not replace it (H12).',
      preheat_sent_at:
        'When the printer acknowledged the heater command (H11); null before pre-heat. A reservation with it set is locked.',
      decision:
        'What the decision run that chose the start recorded, for its explanation (scheduler spec 11.1), as a JSON object.',
      created_at: 'When the reservation was made.',
    },
  );
}

async function createDecisionLog(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_decision_log')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('decided_at', 'timestamptz', (col) => col.notNull())
    .addColumn('mode', 'text', (col) => col.notNull().check(sql`mode in ('off', 'shadow', 'on')`))
    .addColumn('kind', 'text', (col) =>
      col.notNull().check(sql`kind in ('start', 'wait', 'measure', 'none')`),
    )
    .addColumn('reason', 'text', (col) => col.notNull())
    .addColumn('plate_id', 'uuid')
    .addColumn('plate_version_id', 'uuid')
    .addColumn('order_id', 'uuid')
    .addColumn('heat_at', 'timestamptz')
    .addColumn('print_at', 'timestamptz')
    .addColumn('ends_at', 'timestamptz')
    .addColumn('awaits_confirmation', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('explanation', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(explanation) = 'array'`),
    )
    .execute();
  await db.schema
    .createIndex('scheduler_decision_log_printer_decided')
    .on('scheduler_decision_log')
    .columns(['printer_id', 'decided_at'])
    .execute();
  await db.schema
    .createIndex('scheduler_decision_log_decided')
    .on('scheduler_decision_log')
    .column('decided_at')
    .execute();
  await describeTable(
    db,
    'scheduler_decision_log',
    "The scheduler's decision for a printer, written whenever it differs from the printer's previous one (M3 plan Task 7.3), so what the engine wanted can be set against the starts people made (backlog F160). Kept 90 days. The plate, version and order are kept as ids without a reference, so an entry outlives them.",
    {
      id: 'The entry.',
      printer_id: 'The printer; deleting it deletes its entries.',
      decided_at: 'When the decision run that made it read the farm.',
      mode: 'The scheduler mode it ran in: `shadow` decides without acting, `on` acts, and `off` marks when the scheduler stopped deciding.',
      kind: '`start`, `wait` or `measure` from the engine, or `none` for a printer it left out.',
      reason:
        'For `start` the rule that chose the plate, for `wait` the wait reason, for `measure` its reason, and for `none` why the printer was left out, such as `busy`, `not_cleared` or `off`.',
      plate_id: 'The plate a start would print; null for any other kind.',
      plate_version_id: 'The plate version a start would print; null for any other kind.',
      order_id: 'The lead order of a start; null for any other kind.',
      heat_at: 'When pre-heat would begin, or when a measurement would; null otherwise.',
      print_at: 'When the print would begin; null for anything but a start.',
      ends_at: 'When the print or the measurement would end; null otherwise.',
      awaits_confirmation: 'The start would wait for a person to confirm it.',
      explanation:
        "The engine's explanation (scheduler spec 11), in English, as a JSON array of lines.",
    },
  );
}

async function createPersonPicks(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_person_picks')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('picked_at', 'timestamptz', (col) => col.notNull())
    .addColumn('picked_by_id', 'uuid', (col) => col.notNull())
    .addColumn('picked_by_name', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('switch', 'confirm')`))
    .addColumn('plate_id', 'uuid', (col) => col.notNull())
    .addColumn('scheduler_plate_id', 'uuid')
    .addColumn('matched', 'boolean', (col) => col.notNull())
    .execute();
  await db.schema
    .createIndex('scheduler_person_picks_printer_picked')
    .on('scheduler_person_picks')
    .columns(['printer_id', 'picked_at'])
    .execute();
  await describeTable(
    db,
    'scheduler_person_picks',
    "A person's pick of a printer's next plate (M3 plan Task 7.6a): a switch to another plate or the confirmation of the scheduler's start, with the plate the scheduler had chosen then. Kept as long as the decision log. The person and the plates are kept as ids without a reference, so an entry outlives them.",
    {
      id: 'The entry.',
      printer_id: 'The printer; deleting it deletes its entries.',
      picked_at: 'When the person picked.',
      picked_by_id: 'The account that picked.',
      picked_by_name: 'Its username at the time.',
      kind: '`switch` for a plate a person gave the printer, `confirm` for a confirmed start.',
      plate_id: 'The plate the person picked.',
      scheduler_plate_id:
        'The plate the scheduler had chosen or expected for the printer then; null when it had none.',
      matched: 'The person picked the plate the scheduler had chosen.',
    },
  );
}
