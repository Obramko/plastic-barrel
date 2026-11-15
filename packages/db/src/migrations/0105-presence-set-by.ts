import { type Kysely, sql } from 'kysely';

/**
 * Presence managed for other people: who changed a person's week, who set an exception and who said
 * "I'm going" for someone else. A change of presence keeps who said it already (`said_by_id`).
 *
 * `presence.report` (say what someone else does on the spot) splits from `presence.manage` (plan
 * people's weeks). Every role and token that held `presence.manage` gets it, so nobody loses
 * what they could do before.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  const columns = [
    [
      'person_schedules',
      'changed_by',
      'Who last changed the week; null once that account is deleted, or for weeks changed before it was kept.',
      'Their username at the time, kept after the account is gone; null for weeks changed before it was kept.',
    ],
    [
      'schedule_exceptions',
      'set_by',
      'Who set the exception; null once that account is deleted, or for exceptions set before it was kept.',
      'Their username at the time, kept after the account is gone; null for exceptions set before it was kept.',
    ],
    [
      'on_my_way',
      'set_by',
      'Who said it, when it is not the person on the way: someone with `presence.report` answered for them. Null when they said it themselves, or once that account is deleted.',
      'Their username at the time, kept after the account is gone; null when the person on the way said it themselves.',
    ],
  ] as const;
  for (const [table, prefix, idText, nameText] of columns) {
    await db.schema
      .alterTable(table)
      .addColumn(`${prefix}_id`, 'uuid', (col) => col.references('users.id').onDelete('set null'))
      .addColumn(`${prefix}_name`, 'text')
      .execute();
    await sql`comment on column ${sql.ref(`${table}.${prefix}_id`)} is ${sql.lit(idText)}`.execute(
      db,
    );
    await sql`comment on column ${sql.ref(`${table}.${prefix}_name`)} is ${sql.lit(nameText)}`.execute(
      db,
    );
  }
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_append(permissions, 'presence.report')
      where 'presence.manage' = any(permissions) and not ('presence.report' = any(permissions))`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['roles', 'api_tokens'] as const) {
    await sql`update ${sql.table(table)}
      set permissions = array_remove(permissions, 'presence.report')`.execute(db);
  }
  await db.schema
    .alterTable('on_my_way')
    .dropColumn('set_by_id')
    .dropColumn('set_by_name')
    .execute();
  await db.schema
    .alterTable('schedule_exceptions')
    .dropColumn('set_by_id')
    .dropColumn('set_by_name')
    .execute();
  await db.schema
    .alterTable('person_schedules')
    .dropColumn('changed_by_id')
    .dropColumn('changed_by_name')
    .execute();
}
