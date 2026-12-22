import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The browsers that take push notifications (Web Push spec 2). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table push_devices (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references users(id) on delete cascade,
    session_id text not null unique references sessions(id) on delete cascade,
    endpoint text not null unique,
    p256dh text not null,
    auth text not null,
    name text not null,
    created_at timestamptz not null,
    last_sent_at timestamptz
  )`.execute(db);
  await sql`create index push_devices_user on push_devices (user_id)`.execute(db);
  await describeTable(
    db,
    'push_devices',
    'The browsers people turned push notifications on in. A device goes with the session it belongs to, so signing out ends its notifications.',
    {
      id: 'Device id; messages sent to it carry it as their address in `channel_messages`.',
      user_id: 'Whose notifications it gets.',
      session_id:
        'The sign-in session of the browser. Ending the session removes the device; a session that only ran out keeps it until the person signs in there again.',
      endpoint:
        'The address at the push service of the browser’s vendor that messages are sent to.',
      p256dh: 'The browser’s public key, which messages to it are encrypted for (RFC 8291).',
      auth: 'The browser’s authentication secret, the other half of that encryption.',
      name: 'What the person sees in the list, such as "Chrome on Android".',
      created_at: 'When push was turned on in the browser.',
      last_sent_at: 'When the push service last took a message for it; null before the first one.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table push_devices`.execute(db);
}
