import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * When an AI connection's key stops being valid, as the person entered it, and since when a check
 * finds it rejected (AI key expiry spec). The farm reminds of the first and tells of the second.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table ai_connections
    add column key_valid_until date,
    add column key_rejected_at timestamptz`.execute(db);
  await describeTable(
    db,
    'ai_connections',
    'A model at an AI provider that the farm may ask, such as for colour suggestions. Added by the owner; used only where a use picks it.',
    {
      key_valid_until:
        'The last day the key is valid, as the person entered it from the provider; null for a key without an end, an unknown end or no key. A new key without a date clears it.',
      key_rejected_at:
        'When a check first found the key rejected by the provider (HTTP 401 or 403) since the last check that worked; null while it works. A check that works and a new key clear it.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table ai_connections
    drop column key_rejected_at,
    drop column key_valid_until`.execute(db);
}
