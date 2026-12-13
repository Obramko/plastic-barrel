import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Cameras that other apps watch through the farm (cameras in other apps design, ADR 0023): one row
 * per printer and camera, with the key of its URLs and the webcam entry the farm wrote for it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table camera_feeds (
    id uuid primary key default gen_random_uuid(),
    printer_id uuid not null references printers(id) on delete cascade,
    camera text not null,
    key text unique,
    state text not null check (state in ('pending_write', 'written', 'pending_remove')),
    uid text,
    failure text,
    created_by uuid references users(id) on delete set null,
    created_at timestamptz not null,
    unique (printer_id, camera),
    check ((key is null) = (state = 'pending_remove'))
  )`.execute(db);
  await describeTable(
    db,
    'camera_feeds',
    'A camera that Fluidd, Mobileraker and other apps watch through the farm, by a key in the URL, with the light on while they do.',
    {
      id: 'Feed id.',
      printer_id: 'The printer of the camera; the feed goes with it.',
      camera: "The camera's name on the printer.",
      key: 'The key in the URLs of the stream and the picture; it lets its holder watch this camera and nothing else. Null once the feed was turned off and waits for its entry to be removed.',
      state:
        '`pending_write`: the entry waits for the printer to be written; `written`: the entry is on the printer; `pending_remove`: turned off, the entry waits for the printer to be removed.',
      uid: "The printer software's id of the webcam entry the farm wrote; null before it was written.",
      failure: 'Why the last write to the printer failed; null when it worked.',
      created_by: 'Who turned the feed on; null for a person since deleted.',
      created_at: 'When the feed was turned on.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table camera_feeds`.execute(db);
}
