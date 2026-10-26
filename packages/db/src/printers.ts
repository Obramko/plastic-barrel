import type {
  JobState,
  KlippyState,
  NeedsCheckReason,
  PrinterMode,
  PrinterRuntime,
} from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, PrintersTable } from './database.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

export interface NewPrinter {
  name: string;
  adapter: 'moonraker';
  baseUrl: string;
  apiKey: string | null;
  tags?: string[];
  grid?: { x: number; y: number };
}

/** A stored printer. The API key is never part of it; use `getSecret` where the adapter needs it. */
export interface PrinterRecord {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  grid: { x: number; y: number } | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastKlippy: KlippyState | null;
  createdAt: Date;
}

export interface PrinterChanges {
  name?: string;
  baseUrl?: string;
  apiKey?: string | null;
  tags?: string[];
  grid?: { x: number; y: number } | null;
}

/** Everything the printer reducer needs to resume after a restart. */
export type StoredRuntime = PrinterRuntime;

function toRecord(row: Selectable<PrintersTable>): PrinterRecord {
  return {
    id: row.id,
    name: row.name,
    adapter: row.adapter,
    baseUrl: row.base_url,
    tags: row.tags,
    grid: row.grid_x === null || row.grid_y === null ? null : { x: row.grid_x, y: row.grid_y },
    mode: row.mode as PrinterMode,
    needsCheck:
      row.needs_check_reason === null
        ? null
        : { reason: row.needs_check_reason as NeedsCheckReason },
    everConnected: row.ever_connected,
    plateCleared: row.plate_cleared,
    lastJobState: row.last_job_state as JobState | null,
    lastKlippy: row.last_klippy as KlippyState | null,
    createdAt: row.created_at,
  };
}

export class PrinterRepository {
  readonly #db: Kysely<Database>;
  readonly #key: Buffer;

  constructor(db: Kysely<Database>, secretKey: Buffer) {
    this.#db = db;
    this.#key = secretKey;
  }

  /**
   * An empty key means no key. Fastify's type coercion also turns a JSON `null` into `''` for a
   * string-or-null field, so both must end up as no key rather than an encrypted empty string.
   */
  #encryptKey(apiKey: string | null): string | null {
    return apiKey === null || apiKey === '' ? null : encryptSecret(apiKey, this.#key);
  }

  async create(input: NewPrinter): Promise<PrinterRecord> {
    const row = await this.#db
      .insertInto('printers')
      .values({
        name: input.name,
        adapter: input.adapter,
        base_url: input.baseUrl,
        api_key_encrypted: this.#encryptKey(input.apiKey),
        tags: input.tags ?? [],
        grid_x: input.grid?.x ?? null,
        grid_y: input.grid?.y ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRecord(row);
  }

  async list(): Promise<PrinterRecord[]> {
    const rows = await this.#db.selectFrom('printers').selectAll().orderBy('name').execute();
    return rows.map(toRecord);
  }

  async get(id: string): Promise<PrinterRecord | null> {
    const row = await this.#db
      .selectFrom('printers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  async getSecret(id: string): Promise<string | null> {
    const row = await this.#db
      .selectFrom('printers')
      .select('api_key_encrypted')
      .where('id', '=', id)
      .executeTakeFirst();
    const token = row?.api_key_encrypted ?? null;
    return token === null ? null : decryptSecret(token, this.#key);
  }

  /** Whether the printer has an API key, without decrypting it. */
  async hasSecret(id: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('printers')
      .select('api_key_encrypted')
      .where('id', '=', id)
      .executeTakeFirst();
    return (row?.api_key_encrypted ?? null) !== null;
  }

  async updateRuntime(id: string, runtime: StoredRuntime): Promise<void> {
    await this.#db
      .updateTable('printers')
      .set({
        mode: runtime.mode,
        needs_check_reason: runtime.needsCheck?.reason ?? null,
        ever_connected: runtime.everConnected,
        plate_cleared: runtime.plateCleared,
        last_job_state: runtime.lastJobState,
        last_klippy: runtime.lastKlippy,
      })
      .where('id', '=', id)
      .execute();
  }

  async update(id: string, changes: PrinterChanges): Promise<void> {
    const values: Record<string, unknown> = {};
    if (changes.name !== undefined) values.name = changes.name;
    if (changes.baseUrl !== undefined) values.base_url = changes.baseUrl;
    if (changes.apiKey !== undefined) {
      values.api_key_encrypted = this.#encryptKey(changes.apiKey);
    }
    if (changes.tags !== undefined) values.tags = changes.tags;
    if (changes.grid !== undefined) {
      values.grid_x = changes.grid?.x ?? null;
      values.grid_y = changes.grid?.y ?? null;
    }
    if (Object.keys(values).length === 0) return;
    await this.#db.updateTable('printers').set(values).where('id', '=', id).execute();
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.#db.deleteFrom('printers').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
