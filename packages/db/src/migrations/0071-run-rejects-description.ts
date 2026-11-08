import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.';

/** Says what `rejects` holds before and after a run settles (M2c plan R4, R5). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'print_runs', TABLE, {
    rejects:
      'How many of each part failed, as part id to count; a part with no entry has none. Empty until the run settles, while the objects the printer skipped live only in excluded_objects. From the settle on it holds the full count, the skipped objects at the moment of the clear included, and readers use it alone. Set when a plate is cleared, changed in history or by a recount.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'print_runs', TABLE, {
    rejects:
      'How many of each part failed, as part id to count; a part with no entry has none. Set when a plate is cleared with numbers or recounted.',
  });
}
