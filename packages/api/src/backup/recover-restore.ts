/**
 * Ends a restore that was interrupted (restore over a farm design, section 4): before its commit the
 * farm is the old one, after it the restored one. Whoever calls this holds the server lock, so the
 * restore is not still running.
 */
import type { Database } from '@plastic-barrel/db';
import { createDatabase, noteRestore, putBack, restoreNote, tableExists } from '@plastic-barrel/db';
import type { Kysely } from 'kysely';
import { placeFiles } from './restore-files.ts';

/** `undone`: the old farm is back. `finished`: the restored one is complete. Null: nothing to do. */
export type Recovery = 'undone' | 'finished' | null;

export async function recoverRestore(farm: {
  databaseUrl: string;
  filesDir: string;
}): Promise<Recovery> {
  const db = createDatabase(farm.databaseUrl, 1);
  try {
    return await recover(db, farm.filesDir);
  } finally {
    await db.destroy();
  }
}

export async function recover(db: Kysely<Database>, filesDir: string): Promise<Recovery> {
  if (await putBack(db)) return 'undone';
  // Before the first start there is no such table.
  if (!(await tableExists(db, 'system_state'))) return null;
  const note = await restoreNote(db);
  if (note === null || note.files === null) return null;
  await placeFiles(filesDir, note.files);
  await noteRestore(db, { ...note, files: null });
  return 'finished';
}
