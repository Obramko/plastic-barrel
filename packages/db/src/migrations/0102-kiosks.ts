import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const SESSIONS = 'Browser sign-in sessions behind the `pb_session` cookie.';

/**
 * Kiosks (kiosk design, sections 1 to 4 and 13a): a kiosk is a user with a row in `kiosks`, a screen
 * is a session with a screen id, and a screen signs in through a pairing.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('kiosks')
    .addColumn('user_id', 'uuid', (col) =>
      col.primaryKey().references('users.id').onDelete('cascade'),
    )
    .addColumn('name', 'text', (col) => col.notNull().unique())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('touch', 'board')`))
    .addColumn('shows_all', 'boolean', (col) => col.notNull().defaultTo(true))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'kiosks',
    'A shared screen at the farm (kiosk design, section 1). Each kiosk is a user with no usable password; its roles are cut to the permissions a kiosk may hold. The Access page does not list these users.',
    {
      user_id: 'The kiosk’s user; deleting the user deletes the kiosk, its screens and pairings.',
      name: 'The kiosk’s name, such as "Farm screen"; unique among kiosks.',
      kind: '`touch` (a touch screen with buttons) or `board` (a display board with nothing to press).',
      shows_all:
        'Whether the kiosk shows every printer (kiosk design, section 13a). When false it shows only what `kiosk_shows` lists, and nothing when that is empty.',
      created_at: 'When the kiosk was made.',
    },
  );

  await db.schema
    .createTable('kiosk_shows')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('kiosk_id', 'uuid', (col) =>
      col.notNull().references('kiosks.user_id').onDelete('cascade'),
    )
    .addColumn('location_id', 'uuid', (col) => col.references('locations.id').onDelete('cascade'))
    .addColumn('place_id', 'uuid', (col) => col.references('places.id').onDelete('cascade'))
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('cascade'))
    .addCheckConstraint(
      'kiosk_shows_one_thing',
      sql`num_nonnulls(location_id, place_id, printer_id) = 1`,
    )
    .addUniqueConstraint(
      'kiosk_shows_once',
      ['kiosk_id', 'location_id', 'place_id', 'printer_id'],
      (c) => c.nullsNotDistinct(),
    )
    .execute();
  await describeTable(
    db,
    'kiosk_shows',
    'What a kiosk that does not show everything shows (kiosk design, section 13a): whole locations, places and single printers, one per row. A deleted location, place or printer drops out of the list.',
    {
      id: 'The row.',
      kiosk_id: 'The kiosk.',
      location_id: 'A location whose printers the kiosk shows, or null.',
      place_id: 'A place whose printers the kiosk shows, or null.',
      printer_id: 'A single printer the kiosk shows, or null.',
    },
  );

  await db.schema
    .alterTable('sessions')
    .addColumn('screen_id', 'uuid', (col) => col.unique())
    .addColumn('screen_name', 'text')
    .addColumn('connected_by', 'text')
    .addColumn('connected_at', 'timestamptz')
    .addColumn('last_seen_at', 'timestamptz')
    .execute();
  await describeTable(db, 'sessions', SESSIONS, {
    screen_id:
      'For a kiosk screen, the id the Kiosks tab names it by; null for a person’s session. A screen’s session moves its `expires_at` forward on every request.',
    screen_name:
      'For a kiosk screen, its name, such as "By the rack"; null for a person’s session.',
    connected_by: 'For a kiosk screen, the username of whoever connected it; null otherwise.',
    connected_at: 'For a kiosk screen, when it was connected; null otherwise.',
    last_seen_at:
      'For a kiosk screen, its last request, written at most once a minute; null otherwise.',
  });

  await db.schema
    .createTable('kiosk_pairings')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('qr', 'code')`))
    .addColumn('code_hash', 'text', (col) => col.notNull().unique())
    .addColumn('secret_hash', 'text', (col) => col.unique())
    .addColumn('kiosk_id', 'uuid', (col) => col.references('kiosks.user_id').onDelete('cascade'))
    .addColumn('screen_name', 'text')
    .addColumn('approved_by', 'text')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'kiosk_pairings',
    'A screen on its way to signing in as a kiosk (kiosk design, section 3), for 10 minutes. A `qr` pairing is asked for by the screen, which alone holds its secret, and approved from a phone; a `code` pairing is made on the Kiosks tab for one kiosk and typed on the screen. A pairing is gone once used or expired.',
    {
      id: 'The pairing.',
      kind: '`qr` or `code`.',
      code_hash:
        'SHA-256 of the code: the one in the QR address, or the 8 digits typed on the screen.',
      secret_hash:
        'For `qr`, SHA-256 of the secret only the asking screen holds; the session goes to whoever shows it. Null for `code`.',
      kiosk_id: 'The kiosk the screen signs in as; null for a `qr` pairing not approved yet.',
      screen_name: 'The name the new screen gets; null names it "Screen N".',
      approved_by: 'The username of whoever approved or made the pairing; null until then.',
      created_at: 'When the pairing was made.',
      expires_at: 'When the pairing stops working.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('kiosk_pairings').execute();
  await db.schema
    .alterTable('sessions')
    .dropColumn('screen_id')
    .dropColumn('screen_name')
    .dropColumn('connected_by')
    .dropColumn('connected_at')
    .dropColumn('last_seen_at')
    .execute();
  await db.schema.dropTable('kiosk_shows').execute();
  await db.schema.dropTable('kiosks').execute();
}
