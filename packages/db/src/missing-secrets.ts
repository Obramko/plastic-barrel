/**
 * The secrets a restore without the archive's key could not keep (restore over a farm design, section
 * 6): clearing them, and the list a person works through to enter them again.
 */
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';
import { tableExists } from './farm-backup.ts';
import { ENCRYPTED_COLUMNS } from './secrets.ts';

const MISSING = 'missing_secrets';

type SecretTable = (typeof ENCRYPTED_COLUMNS)[number]['table'];

/** What the farm keeps: where a secret was. Its name is read when the list is, so it stays current. */
interface Entry {
  table: SecretTable;
  id: string;
}

const KINDS = {
  printers: 'printer',
  ai_connections: 'ai_connection',
  farm_secrets: 'farm_secret',
} as const satisfies Record<SecretTable, string>;

/** The order of the list: what stops printers first. */
const ORDER: readonly SecretTable[] = ['printers', 'ai_connections', 'farm_secrets'];

/** A secret a person has to enter again. */
export interface MissingSecret {
  kind: (typeof KINDS)[SecretTable];
  /** The printer or AI connection it belongs to, or which secret of the farm it is. */
  id: string;
  /** The name of the printer or connection; null for a secret of the farm itself. */
  name: string | null;
}

/** Secrets the farm makes anew by itself. */
const OWN_SECRETS: readonly string[] = ['push_vapid_keys'];

/**
 * Clears every encrypted column in one transaction and keeps the list of what was in them. The
 * database may be at an older migration, without some of the tables and columns.
 */
export async function clearSecrets(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const cleared: Entry[] = [];
    for (const { table, column, id } of ENCRYPTED_COLUMNS) {
      if (!(await tableExists(trx, table))) continue;
      const { rows } = await sql<{ id: string }>`
        select ${sql.ref(id)}::text as id from ${sql.table(table)}
        where ${sql.ref(column)} is not null order by 1`.execute(trx);
      if (rows.length === 0) continue;
      cleared.push(...rows.map((row) => ({ table, id: row.id })));
      if (table === 'farm_secrets') {
        await sql`delete from farm_secrets`.execute(trx);
        continue;
      }
      // What the farm knows about an AI key goes with the key.
      const about = table === 'ai_connections' ? ['key_valid_until', 'key_rejected_at'] : [];
      const present = await columnsOf(trx, table);
      const empty = [column, ...about.filter((name) => present.has(name))];
      await sql`update ${sql.table(table)}
        set ${sql.join(empty.map((name) => sql`${sql.ref(name)} = null`))}
        where ${sql.ref(column)} is not null`.execute(trx);
    }
    const listed = cleared.filter((entry) => !OWN_SECRETS.includes(entry.id));
    // An archive of a farm that lost its secrets before still lists those.
    const earlier = (await read(trx)).filter(
      (old) => !listed.some((entry) => entry.table === old.table && entry.id === old.id),
    );
    const value = JSON.stringify([...earlier, ...listed]);
    await trx
      .insertInto('system_state')
      .values({ key: MISSING, value })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
      .execute();
  });
}

async function columnsOf(db: Kysely<Database>, table: string): Promise<Set<string>> {
  const { rows } = await sql<{ name: string }>`
    select column_name as name from information_schema.columns
    where table_schema = 'public' and table_name = ${table}`.execute(db);
  return new Set(rows.map((row) => row.name));
}

async function read(db: Kysely<Database>): Promise<Entry[]> {
  const row = await db
    .selectFrom('system_state')
    .select('value')
    .where('key', '=', MISSING)
    .executeTakeFirst();
  return (row?.value ?? []) as Entry[];
}

export class MissingSecretRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * What is still to be entered. An entry goes for good once its secret is there, its printer is
   * archived, its connection is removed, or its printer answers without a key (`connected`).
   */
  async list(connected: (printerId: string) => boolean): Promise<MissingSecret[]> {
    const entries = await read(this.#db);
    if (entries.length === 0) return [];
    const ids = (table: SecretTable) =>
      entries.filter((entry) => entry.table === table).map((entry) => entry.id);
    const left: MissingSecret[] = [];
    for (const table of ORDER) {
      const wanted = ids(table);
      if (wanted.length === 0) continue;
      if (table === 'farm_secrets') {
        const entered = await this.#db.selectFrom(table).select('key').execute();
        const there = new Set<string>(entered.map((row) => row.key));
        left.push(
          ...wanted
            .filter((id) => !there.has(id))
            .map((id) => ({ kind: KINDS[table], id, name: null })),
        );
        continue;
      }
      const rows =
        table === 'printers'
          ? await this.#db
              .selectFrom('printers')
              .select(['id', 'name'])
              .where('id', 'in', wanted)
              .where('api_key_encrypted', 'is', null)
              .where('archived_at', 'is', null)
              .orderBy('name')
              .execute()
          : await this.#db
              .selectFrom('ai_connections')
              .select(['id', 'name'])
              .where('id', 'in', wanted)
              .where('key_encrypted', 'is', null)
              .orderBy('name')
              .execute();
      left.push(
        ...rows
          .filter((row) => table !== 'printers' || !connected(row.id))
          .map((row) => ({ kind: KINDS[table], id: row.id, name: row.name })),
      );
    }
    if (left.length < entries.length) await this.#keep(entries, left);
    return left;
  }

  /** Drops the list: nobody needs the rest. */
  async hide(): Promise<void> {
    await this.#db.deleteFrom('system_state').where('key', '=', MISSING).execute();
  }

  async #keep(entries: readonly Entry[], left: readonly MissingSecret[]): Promise<void> {
    if (left.length === 0) return this.hide();
    const kept = entries.filter((entry) =>
      left.some((secret) => secret.kind === KINDS[entry.table] && secret.id === entry.id),
    );
    // An update alone, so a list hidden meanwhile stays hidden.
    await this.#db
      .updateTable('system_state')
      .set({ value: JSON.stringify(kept) })
      .where('key', '=', MISSING)
      .execute();
  }
}
