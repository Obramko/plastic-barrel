import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Passkeys, which sign a person in with their device instead of a password (accounts spec 5). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('passkeys')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('credential_id', 'text', (col) => col.notNull().unique())
    .addColumn('public_key', 'bytea', (col) => col.notNull())
    .addColumn('counter', 'bigint', (col) => col.notNull())
    .addColumn('transports', sql`text[]`, (col) => col.notNull())
    .addColumn('host', 'text', (col) => col.notNull())
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('last_used_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('passkeys_user').on('passkeys').column('user_id').execute();
  await describeTable(
    db,
    'passkeys',
    'Passkeys people sign in with. The private half stays on the person’s device; nothing here is a secret.',
    {
      id: 'The passkey.',
      user_id: 'Whom it signs in. Deleting the user deletes it.',
      credential_id: 'The device’s own id of the passkey, base64url.',
      public_key: 'The public key, COSE-encoded, that the device’s signatures are checked with.',
      counter:
        'How often the device says it used the passkey. A sign-in with a lower number means a copy and is refused; synced passkeys always say 0.',
      transports: 'How browsers reach the device, such as `internal`, `hybrid` or `usb`.',
      host: 'The host name of the farm’s public address when it was added. Browsers offer the passkey under this name only.',
      name: 'What the person called it.',
      created_at: 'When it was added.',
      last_used_at: 'When it last signed the person in; null before the first time.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('passkeys').execute();
}
