import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('notification_reads')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('notification_id', 'uuid', (col) =>
      col.notNull().references('notifications.id').onDelete('cascade'),
    )
    .addColumn('read_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('notification_reads_pk', ['user_id', 'notification_id'])
    .execute();
  await db.schema
    .createIndex('notification_reads_notification_idx')
    .on('notification_reads')
    .column('notification_id')
    .execute();
  await describeTable(
    db,
    'notification_reads',
    'Which notifications each person has read; a notification without a row is unread for them.',
    {
      user_id: 'The person who read it.',
      notification_id: 'The notification.',
      read_at: 'When they first marked it read.',
    },
  );

  // Read state used to be shared by the whole farm: what was read stays read for everyone.
  await sql`insert into notification_reads (user_id, notification_id, read_at)
            select users.id, notifications.id, notifications.read_at
            from users cross join notifications
            where notifications.read_at is not null`.execute(db);
  await db.schema.alterTable('notifications').dropColumn('read_at').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').addColumn('read_at', 'timestamptz').execute();
  await sql`update notifications
            set read_at = (select min(read_at) from notification_reads
                           where notification_reads.notification_id = notifications.id)`.execute(
    db,
  );
  await describeTable(
    db,
    'notifications',
    'Events shown in the notification centre and sent to channels.',
    {
      read_at: 'When it was marked read; null while unread.',
    },
  );
  await db.schema.dropTable('notification_reads').execute();
}
