import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The record of what channels send and what people press in them (notifications design section
 * 10, plan R2), so the farm can be measured and a channel extension can edit what it sent before a
 * restart. Both are pruned after the farm's `deliveryLogDays`.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('channel_messages')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('address', 'text', (col) => col.notNull())
    .addColumn('chat_kind', 'text', (col) =>
      col.notNull().check(sql`chat_kind in ('private', 'group')`),
    )
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('shelf', 'text', (col) =>
      col.notNull().check(sql`shelf in ('now', 'visit', 'dispatcher', 'log', 'reply')`),
    )
    .addColumn('state', 'text', (col) =>
      col.check(
        sql`state in ('planned', 'time_to_go', 'on_the_way', 'postponed', 'done', 'nobody_going')`,
      ),
    )
    .addColumn('location_id', 'uuid', (col) => col.references('locations.id').onDelete('set null'))
    .addColumn('printer_ids', sql`uuid[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('notification_ids', sql`uuid[]`, (col) => col.notNull().defaultTo(sql`'{}'`))
    .addColumn('rang', 'boolean', (col) => col.notNull())
    .addColumn('ref', 'text', (col) => col.notNull())
    .addColumn('sent_at', 'timestamptz', (col) => col.notNull())
    .addColumn('edited_at', 'timestamptz')
    .addColumn('removed_at', 'timestamptz')
    .execute();
  await db.schema
    .createIndex('channel_messages_channel_sent')
    .on('channel_messages')
    .columns(['channel', 'sent_at'])
    .execute();
  await db.schema
    .createIndex('channel_messages_ref')
    .on('channel_messages')
    .columns(['channel', 'address', 'ref'])
    .execute();
  await db.schema
    .createIndex('channel_messages_sent')
    .on('channel_messages')
    .column('sent_at')
    .execute();
  await describeTable(
    db,
    'channel_messages',
    'A message a channel extension sent to a chat (notifications design section 10, plan R2): what it was about, whether it rang, and when it was edited or removed. The extension reads its recent messages back after a restart to edit them. Removed after the farm’s `deliveryLogDays`.',
    {
      id: 'The record of the message.',
      channel: 'The channel kind, for example `telegram`.',
      address: 'The chat within the channel.',
      chat_kind: 'Whether the chat is `private` (one person) or a `group`, as it was linked.',
      user_id: 'The person of a private chat; null for a group, or once the account is deleted.',
      shelf:
        'The shelf the message was on: `now`, `visit`, `dispatcher` or `log`, or `reply` for an answer to a command.',
      state:
        'The state of a visit message (`planned`, `time_to_go`, `on_the_way`, `postponed`, `done`, `nobody_going`); null for any other message.',
      location_id: 'The location a visit message is about; null for others, or once it is deleted.',
      printer_ids: 'The printers the message is about, as they are now; ids without a reference.',
      notification_ids:
        'The notifications the message carries, as they are now; ids without a reference.',
      rang: 'Whether it was sent with sound.',
      ref: 'The channel’s own id of the message, which the extension edits and deletes it by.',
      sent_at: 'When it was sent.',
      edited_at: 'When it was last edited; null if never.',
      removed_at: 'When it was deleted from the chat; null while it is there.',
    },
  );

  await db.schema
    .createTable('channel_presses')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('channel', 'text', (col) => col.notNull())
    .addColumn('address', 'text', (col) => col.notNull())
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('message_id', 'uuid', (col) =>
      col.references('channel_messages.id').onDelete('set null'),
    )
    .addColumn('action', 'text', (col) => col.notNull())
    .addColumn('at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema.createIndex('channel_presses_at').on('channel_presses').column('at').execute();
  await describeTable(
    db,
    'channel_presses',
    'A press of a button in a channel (notifications design section 10, plan R2): who pressed what, on which message. Removed after the farm’s `deliveryLogDays`.',
    {
      id: 'The press.',
      channel: 'The channel kind, for example `telegram`.',
      address: 'The chat the button was in.',
      user_id:
        'The person who pressed, through the private chat they linked; null when they linked none, or once the account is deleted.',
      message_id:
        'The recorded message the button was on; null when that message is not in the record.',
      action:
        'What the button does, as the extension names it, such as `on_my_way`, `postpone`, `clear` or `decline`.',
      at: 'When it was pressed.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('channel_presses').execute();
  await db.schema.dropTable('channel_messages').execute();
}
