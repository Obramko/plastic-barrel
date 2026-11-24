import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The simple player (scheduler rethink stage 5): its decision log, kept 30 days (spec 12.2), and the
 * switch's history taking `player`. The setting `schedulerMode` stays as it is: a farm that was off
 * stays off until a person switches. `down` drops the log and turns `player` back into `off`.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('player_decisions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('at', 'timestamptz', (col) => col.notNull())
    .addColumn('scheduler', 'text', (col) => col.notNull())
    .addColumn('acted', 'boolean', (col) => col.notNull())
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('printer_name', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('start', 'nothing')`))
    .addColumn('queue_id', 'uuid')
    .addColumn('row_id', 'uuid')
    .addColumn('plate_id', 'uuid')
    .addColumn('version_id', 'uuid')
    .addColumn('sentence', 'text', (col) => col.notNull())
    .addColumn('reasons', 'jsonb', (col) => col.notNull())
    .addColumn('input', 'jsonb', (col) => col.notNull())
    .addColumn('outcome', 'text', (col) =>
      col.notNull().check(sql`outcome in ('started', 'waiting', 'dropped', 'none')`),
    )
    .addColumn('outcome_reason', 'text')
    .addColumn('seq', 'bigint', (col) => col.generatedAlwaysAsIdentity())
    .execute();
  await db.schema.createIndex('player_decisions_at').on('player_decisions').column('at').execute();
  await db.schema
    .createIndex('player_decisions_printer_at')
    .on('player_decisions')
    .columns(['printer_id', 'at'])
    .execute();
  await describeTable(
    db,
    'player_decisions',
    'Every decision of the scheduler for a ready printer, with its sentence and the reasons that mattered, so a wrong start can be traced (scheduler rethink spec 12.2). Kept 30 days.',
    {
      id: 'Identifier.',
      at: 'When the scheduler decided.',
      scheduler: 'The scheduler that decided: player.',
      acted:
        'True when the farm acted on it (the switch was on); false for a decision only shown, such as the start dialog’s.',
      printer_id: 'The printer decided for; null once the printer is deleted.',
      printer_name: 'The printer’s name at the time.',
      kind: 'start: a plate to start; nothing: the printer stays idle, and the sentence says why.',
      queue_id:
        'The queue the plate came from; null for nothing. No reference: the log outlives the queue.',
      row_id:
        'The row the plate came from; null for nothing. No reference: the log outlives the row.',
      plate_id: 'The plate chosen; null for nothing. No reference: the log outlives the plate.',
      version_id: 'The plate version chosen; null for nothing.',
      sentence: 'The decision in one English sentence.',
      reasons:
        'The decision as data: the rule that chose, the visit, the queues passed over and why, the candidates that lost.',
      input:
        'The part of the snapshot that mattered: the printer, its candidates and the planned visits of its location.',
      outcome:
        'started: the farm started it; waiting: it waits for a person to confirm; dropped: the server’s check refused it; none: nothing to start, or the switch was off.',
      outcome_reason: 'Why a start was dropped, as the check’s code; null otherwise.',
      seq: 'The order of the decisions, for two written within the same moment.',
    },
  );
  for (const column of ['from_mode', 'to_mode']) {
    await sql`alter table scheduler_mode_changes drop constraint if exists ${sql.raw(`scheduler_mode_changes_${column}_check`)}`.execute(
      db,
    );
    await sql`alter table scheduler_mode_changes add constraint ${sql.raw(`scheduler_mode_changes_${column}_check`)}
      check (${sql.raw(column)} in ('off', 'shadow', 'on', 'player'))`.execute(db);
  }
  await sql`comment on column scheduler_mode_changes.from_mode is
    'The mode before the change: off or player; shadow and on are the old engine''s, kept in the history.'`.execute(
    db,
  );
  await sql`comment on column scheduler_mode_changes.to_mode is
    'The mode after the change: off or player; shadow and on are the old engine''s, kept in the history.'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('player_decisions').execute();
  await sql`update farm_settings set value = '"off"', updated_at = now()
    where key = 'schedulerMode' and value = '"player"'`.execute(db);
  await sql`update user_settings set value = '"off"'
    where key = 'schedulerMode' and value = '"player"'`.execute(db);
  await sql`update setting_values set value = '"off"', updated_at = now()
    where key = 'schedulerMode' and value = '"player"'`.execute(db);
  await sql`delete from scheduler_mode_changes where from_mode = 'player' or to_mode = 'player'`.execute(
    db,
  );
  for (const column of ['from_mode', 'to_mode']) {
    await sql`alter table scheduler_mode_changes drop constraint ${sql.raw(`scheduler_mode_changes_${column}_check`)}`.execute(
      db,
    );
    await sql`alter table scheduler_mode_changes add constraint ${sql.raw(`scheduler_mode_changes_${column}_check`)}
      check (${sql.raw(column)} in ('off', 'shadow', 'on'))`.execute(db);
  }
}
