/**
 * What a restored farm does at its first start (restore over a farm design, section 5). The restore
 * leaves a note in the restored database, since the database may be at an older migration then; the
 * server acts on it once it has migrated.
 */
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

const RESTORED = 'restored';

/** Who a change of the scheduler mode after a restore is recorded under. */
const RESTORE_NAME = 'restore';

/** What a restore leaves for the next start. */
export interface RestoreNote {
  /** Whether a farm that held data was replaced. */
  replaced: boolean;
  /** The folder with the archive's files that still have to take their place, or null. */
  files: string | null;
}

/** Writes the note, in place of one that is there. */
export async function noteRestore(db: Kysely<Database>, note: RestoreNote): Promise<void> {
  const value = JSON.stringify(note);
  await db
    .insertInto('system_state')
    .values({ key: RESTORED, value })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
    .execute();
}

/** The note of a restore that no start has acted on yet. */
export async function restoreNote(db: Kysely<Database>): Promise<RestoreNote | null> {
  const row = await db
    .selectFrom('system_state')
    .select('value')
    .where('key', '=', RESTORED)
    .executeTakeFirst();
  return row === undefined ? null : (row.value as RestoreNote);
}

/**
 * Acts on the note, once: every printer waits for a check, since the farm remembers a moment that
 * has passed. A check with a reason of its own keeps it, except one that a print start clears. A farm
 * that was replaced also stops starting plates by itself, as its queues hold plates that were printed
 * since. Answers null when there is no note.
 */
export async function applyRestore(
  db: Kysely<Database>,
  now: Date,
): Promise<{ replaced: boolean; printers: number } | null> {
  return db.transaction().execute(async (trx) => {
    const note = await restoreNote(trx);
    if (note === null) return null;
    const latched = await trx
      .updateTable('printers')
      .set({ needs_check_reason: 'restored' })
      .where('archived_at', 'is', null)
      .where((eb) =>
        eb.or([
          eb('needs_check_reason', 'is', null),
          eb('needs_check_reason', 'in', ['restart', 'reconnected']),
        ]),
      )
      .executeTakeFirst();
    if (note.replaced) await turnAutoStartsOff(trx, now);
    await trx.deleteFrom('system_state').where('key', 'in', [RESTORED, 'last_stop']).execute();
    return { replaced: note.replaced, printers: Number(latched.numUpdatedRows) };
  });
}

async function turnAutoStartsOff(trx: Kysely<Database>, now: Date): Promise<void> {
  const row = await trx
    .selectFrom('farm_settings')
    .select('value')
    .where('key', '=', 'schedulerMode')
    .executeTakeFirst();
  // Off is the default, so a farm without the setting has nothing to turn off.
  if (row === undefined || row.value === 'off') return;
  await trx
    .updateTable('farm_settings')
    .set({ value: JSON.stringify('off'), updated_at: now })
    .where('key', '=', 'schedulerMode')
    .execute();
  await trx
    .insertInto('scheduler_mode_changes')
    .values({
      from_mode: 'on',
      to_mode: 'off',
      changed_by_id: null,
      changed_by_name: RESTORE_NAME,
      at: now,
    })
    .execute();
}
