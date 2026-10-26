import type { OpenWarning, PrinterWarning, WarningCondition } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** One warning of one printer, from when it was raised until it cleared. */
export interface PrinterLogEntry extends OpenWarning {
  printerId: string;
  /** Null while the warning is still open. */
  clearedAt: Date | null;
}

export interface PrinterLogListOptions {
  limit: number;
  /** Only entries listed after this one, newest first: the next page. */
  before?: string | undefined;
}

type Row = {
  id: string;
  printer_id: string;
  condition: string;
  subject: string | null;
  severity: string;
  message: string | null;
  value: number | null;
  raised_at: Date;
  cleared_at: Date | null;
};

function toEntry(row: Row): PrinterLogEntry {
  return {
    id: row.id,
    printerId: row.printer_id,
    condition: row.condition as WarningCondition,
    subject: row.subject,
    severity: row.severity === 'critical' ? 'critical' : 'warning',
    message: row.message,
    value: row.value,
    raisedAt: row.raised_at,
    clearedAt: row.cleared_at,
  };
}

/** The error log of every printer (spec 4.13). Entries go when their printer is deleted. */
export class PrinterLogRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(printerId: string, warning: PrinterWarning, raisedAt: Date): Promise<string> {
    const row = await this.#db
      .insertInto('printer_log')
      .values({
        printer_id: printerId,
        condition: warning.condition,
        subject: warning.subject,
        severity: warning.severity,
        message: warning.message,
        value: warning.value,
        raised_at: raisedAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** Closes an open entry; one that is already closed keeps its time. */
  async clear(id: string, clearedAt: Date): Promise<void> {
    await this.#db
      .updateTable('printer_log')
      .set({ cleared_at: clearedAt })
      .where('id', '=', id)
      .where('cleared_at', 'is', null)
      .execute();
  }

  /** Every entry still open, of every printer, oldest first. */
  async open(): Promise<PrinterLogEntry[]> {
    const rows = await this.#db
      .selectFrom('printer_log')
      .selectAll()
      .where('cleared_at', 'is', null)
      .orderBy('raised_at')
      .orderBy('id')
      .execute();
    return rows.map(toEntry);
  }

  /** One printer's entries, newest first (ties by id). */
  async list(printerId: string, options: PrinterLogListOptions): Promise<PrinterLogEntry[]> {
    let query = this.#db
      .selectFrom('printer_log')
      .selectAll()
      .where('printer_id', '=', printerId)
      .orderBy('raised_at', 'desc')
      .orderBy('id', 'desc')
      .limit(options.limit);
    if (options.before !== undefined) {
      // A cursor that no longer exists compares with null: an empty page.
      query = query.where(
        sql<boolean>`(raised_at, id) < (select raised_at, id from printer_log where id = ${options.before})`,
      );
    }
    return (await query.execute()).map(toEntry);
  }
}
