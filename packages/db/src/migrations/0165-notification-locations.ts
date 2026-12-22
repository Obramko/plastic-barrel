import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const NOTIFICATIONS_DESCRIPTION = 'Events shown in the notification centre and sent to channels.';

/**
 * Keeps the locations a notification is about, so a group chat that follows one location hears of
 * its own (group chat location spec). The stored ones about a printer take the printer's location of
 * today, the default one without a place; the rest keep none, which means the whole farm, as before.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table notifications add column location_ids uuid[]`.execute(db);
  await sql`
    update notifications set location_ids = array[locations.id]
    from printers
      left join places on places.id = printers.place_id
      join locations on locations.id =
        coalesce(places.location_id, (select id from locations where is_default))
    where printers.id = notifications.printer_id`.execute(db);
  await describeTable(db, 'notifications', NOTIFICATIONS_DESCRIPTION, {
    location_ids:
      'The locations it is about when it was raised: the printer’s, the one whose printers cannot be reached, or the one a print block covers; a group chat that follows a location gets those of its own. Null for one about the whole farm, which every group chat gets, and for those without a printer stored before it was recorded.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table notifications drop column location_ids`.execute(db);
}
