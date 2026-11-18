import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const STATES = ['planned', 'time_to_go', 'on_the_way', 'postponed', 'done', 'nobody_going'];

/**
 * A channel's farewell to a person is a visit message of its own (notifications design 5.8, plan
 * R35): one per person, location and stretch of presence, kept so a restart edits it instead of
 * saying goodbye twice.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await states(db, [...STATES, 'farewell']);
  await describeTable(
    db,
    'channel_messages',
    'A message a channel extension sent to a chat (notifications design section 10, plan R2): what it was about, whether it rang, and when it was edited or removed. The extension reads its recent messages back after a restart to edit them. Removed after the farm’s `deliveryLogDays`.',
    {
      state:
        'The state of a visit message (`planned`, `time_to_go`, `on_the_way`, `postponed`, `done`, `nobody_going`), or `farewell` for the message that says goodbye when the farm needs nothing more from the person that day (notifications design 5.8); null for any other message.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from channel_messages where state = 'farewell'`.execute(db);
  await states(db, STATES);
}

async function states(db: Kysely<unknown>, states: string[]): Promise<void> {
  const list = sql.join(states.map((state) => sql.lit(state)));
  await sql`alter table channel_messages drop constraint channel_messages_state_check`.execute(db);
  await sql`alter table channel_messages add constraint channel_messages_state_check check (state in (${list}))`.execute(
    db,
  );
}
