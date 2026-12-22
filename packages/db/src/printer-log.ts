import type {
  ControlVia,
  OpenWarning,
  PauseCause,
  PrinterLogCondition,
  PrinterLogEvent,
  PrinterLogSeverity,
  PrinterLogStretch,
  PrinterWarning,
  WarningCondition,
  WarningRevision,
} from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** One entry of a printer's log: a warning from when it was raised until it cleared, or an event. */
export interface PrinterLogEntry extends Omit<OpenWarning, 'condition' | 'severity'> {
  condition: PrinterLogCondition;
  severity: PrinterLogSeverity;
  printerId: string;
  /** Null while the warning is still open; an event is cleared when it is written. */
  clearedAt: Date | null;
  /** Where a person acted from, for the entries of printer control; null for other entries. */
  via: ControlVia | null;
  /** Whether the printer refused the command the entry records; `message` holds its answer. */
  failed: boolean;
}

/** A warning still open, of any printer. */
export type OpenLogWarning = OpenWarning & { printerId: string; clearedAt: null };

/** Something that happened to a printer that is no trouble, such as a change of its configuration. */
export interface PrinterLogEventEntry {
  condition: PrinterLogEvent;
  /** What it is about, such as the paths of the changed files. */
  subject: string | null;
  /** The device's or the printer's own words about it, such as why a light command failed; null for none. */
  message?: string | null;
  /** A number that goes with it, such as the free bytes before a file was deleted; null for none. */
  value?: number | null;
  /** The person who acted from the farm and where from (printer control spec 9.2). */
  by?: { userId: string | null; via: ControlVia } | null;
  /** The printer refused the command; `message` holds its answer (spec 9.4). */
  failed?: boolean;
}

export interface PrinterLogListOptions {
  limit: number;
  /** Only entries listed after this one, newest first: the next page. */
  before?: string | undefined;
  /** Only the entries of this condition or event. */
  condition?: PrinterLogCondition;
  /** Only entries that failed (true) or did not (false). */
  failed?: boolean;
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
  via: string | null;
  failed: boolean;
};

function toEntry(row: Row): PrinterLogEntry {
  return {
    id: row.id,
    printerId: row.printer_id,
    condition: row.condition as PrinterLogCondition,
    subject: row.subject,
    severity: row.severity as PrinterLogSeverity,
    message: row.message,
    value: row.value,
    raisedAt: row.raised_at,
    clearedAt: row.cleared_at,
    via: row.via as ControlVia | null,
    failed: row.failed,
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

  /**
   * Writes an event, cleared at once since it is a moment rather than lasting trouble; one that
   * lasted, such as a pause, passes its end as `clearedAt`.
   */
  async addEvent(
    printerId: string,
    event: PrinterLogEventEntry,
    at: Date,
    clearedAt: Date = at,
  ): Promise<string> {
    const row = await this.#db
      .insertInto('printer_log')
      .values({
        printer_id: printerId,
        condition: event.condition,
        subject: event.subject,
        severity: 'info',
        message: event.message ?? null,
        value: event.value ?? null,
        raised_at: at,
        cleared_at: clearedAt,
        user_id: event.by?.userId ?? null,
        via: event.by?.via ?? null,
        failed: event.failed ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /**
   * The newest event of `condition` on the printer that the person wrote at or after `since` and
   * the printer did not refuse; null without one. Repeated presses extend it (printer control spec
   * 9.3).
   */
  async recentByPerson(
    printerId: string,
    condition: PrinterLogEvent,
    userId: string,
    since: Date,
  ): Promise<{ id: string; message: string | null; value: number | null } | null> {
    const row = await this.#db
      .selectFrom('printer_log')
      .select(['id', 'message', 'value'])
      .where('printer_id', '=', printerId)
      .where('condition', '=', condition)
      .where('user_id', '=', userId)
      .where('failed', '=', false)
      .where('cleared_at', '>=', since)
      .orderBy('cleared_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row ?? null;
  }

  /** Extends an event to `clearedAt` with a new message and value, as a repeated press does. */
  async extendEvent(
    id: string,
    changes: { message: string | null; value: number | null },
    clearedAt: Date,
  ): Promise<void> {
    await this.#db
      .updateTable('printer_log')
      .set({ message: changes.message, value: changes.value, cleared_at: clearedAt })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Closes an open entry and its open twins, the entries of the same printer, condition and
   * subject: one occurrence recorded twice must not stay open through its twin. One that is already
   * closed keeps its time.
   */
  async clear(id: string, clearedAt: Date): Promise<void> {
    const entry = await this.#db
      .selectFrom('printer_log')
      .select(['printer_id', 'condition', 'subject'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (entry === undefined) return;
    await this.#db
      .updateTable('printer_log')
      .set({ cleared_at: clearedAt })
      .where('cleared_at', 'is', null)
      .where((eb) =>
        eb.or([
          eb('id', '=', id),
          eb.and([
            eb('printer_id', '=', entry.printer_id),
            eb('condition', '=', entry.condition),
            entry.subject === null ? eb('subject', 'is', null) : eb('subject', '=', entry.subject),
            eb('severity', '<>', 'info'),
          ]),
        ]),
      )
      .execute();
  }

  /**
   * Opens an entry for a condition that lasts, or with null closes the open one, at `at`. The open
   * entry with the same subject stays as it is; one with another subject is closed first.
   */
  async setStretch(
    printerId: string,
    condition: PrinterLogStretch,
    open: { subject: string | null } | null,
    at: Date,
  ): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('printer_log')
        .select(['id', 'subject'])
        .where('printer_id', '=', printerId)
        .where('condition', '=', condition)
        .where('cleared_at', 'is', null)
        .execute();
      const kept = open !== null && current.some((row) => row.subject === open.subject);
      const ended = current.filter((row) => !kept || row.subject !== open?.subject);
      if (ended.length > 0) {
        await trx
          .updateTable('printer_log')
          .set({ cleared_at: at })
          .where(
            'id',
            'in',
            ended.map((row) => row.id),
          )
          .execute();
      }
      if (open === null || kept) return;
      await trx
        .insertInto('printer_log')
        .values({
          printer_id: printerId,
          condition,
          subject: open.subject,
          severity: 'info',
          message: null,
          value: null,
          raised_at: at,
        })
        .execute();
    });
  }

  /**
   * Changes the subject, words or value of an open entry, such as a bed warning that a better
   * measurement took over or a changed limit rewords; a closed entry is left alone.
   */
  async revise(id: string, change: WarningRevision): Promise<void> {
    if (Object.keys(change).length === 0) return;
    await this.#db
      .updateTable('printer_log')
      .set(change)
      .where('id', '=', id)
      .where('cleared_at', 'is', null)
      .execute();
  }

  /** Every warning still open, of every active printer, oldest first. Events are never open. */
  async open(): Promise<OpenLogWarning[]> {
    const rows = await this.#db
      .selectFrom('printer_log')
      .innerJoin('printers', 'printers.id', 'printer_log.printer_id')
      .selectAll('printer_log')
      .where('printers.archived_at', 'is', null)
      .where('printer_log.cleared_at', 'is', null)
      .where('printer_log.severity', '<>', 'info')
      .orderBy('printer_log.raised_at')
      .orderBy('printer_log.id')
      .execute();
    return rows.map((row) => ({
      ...toEntry(row),
      condition: row.condition as WarningCondition,
      severity: row.severity === 'critical' ? 'critical' : 'warning',
      clearedAt: null,
    }));
  }

  /**
   * The pauses of the printers that ended at or after `since`, oldest first, with their cause when
   * the printer said it. A pause is written when it ends, so the one going on is not among them.
   */
  async pauses(
    printerIds: string[],
    since: Date,
  ): Promise<Array<{ printerId: string; from: Date; to: Date; cause: PauseCause | null }>> {
    if (printerIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('printer_log')
      .select(['printer_id', 'raised_at', 'cleared_at', 'subject'])
      .where('printer_id', 'in', printerIds)
      .where('condition', '=', 'paused')
      .where('cleared_at', '>=', since)
      .orderBy('raised_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      printerId: row.printer_id,
      from: row.raised_at,
      to: row.cleared_at ?? row.raised_at,
      cause: row.subject === 'runout' || row.subject === 'jam' ? row.subject : null,
    }));
  }

  /** One entry of the printer; null when there is none or it is another printer's. */
  async get(printerId: string, id: string): Promise<PrinterLogEntry | null> {
    const row = await this.#db
      .selectFrom('printer_log')
      .selectAll()
      .where('printer_id', '=', printerId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toEntry(row);
  }

  /**
   * The Klipper stops raised from `from` to `to`, both included, oldest first: of every printer, or
   * of `printerIds` only. A stop without words is left out, since it tells nothing.
   */
  async stops(from: Date, to: Date, printerIds?: string[]): Promise<PrinterLogEntry[]> {
    if (printerIds?.length === 0) return [];
    let query = this.#db
      .selectFrom('printer_log')
      .selectAll()
      .where('condition', 'in', ['klipper_shutdown', 'klipper_error'])
      .where('message', 'is not', null)
      .where('raised_at', '>=', from)
      .where('raised_at', '<=', to)
      .orderBy('raised_at')
      .orderBy('id');
    if (printerIds !== undefined) query = query.where('printer_id', 'in', printerIds);
    return (await query.execute()).map(toEntry);
  }

  /**
   * What lasted on the printers and reaches into the time from `from` to `to`, oldest first: their
   * pauses, their waits for a check and their time off the network. `to` is null while it lasts; a
   * pause is written when it ends, so the one going on is not among them.
   */
  async stretches(
    printerIds: readonly string[],
    from: Date,
    to: Date,
  ): Promise<
    Array<{
      printerId: string;
      condition: 'paused' | PrinterLogStretch;
      subject: string | null;
      from: Date;
      to: Date | null;
    }>
  > {
    if (printerIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('printer_log')
      .select(['printer_id', 'condition', 'subject', 'raised_at', 'cleared_at'])
      .where('printer_id', 'in', [...printerIds])
      .where('condition', 'in', ['paused', 'needs_check', 'offline'])
      .where((eb) => eb.or([eb('cleared_at', 'is', null), eb('cleared_at', '>=', from)]))
      .where('raised_at', '<', to)
      .orderBy('raised_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      printerId: row.printer_id,
      condition: row.condition as 'paused' | PrinterLogStretch,
      subject: row.subject,
      from: row.raised_at,
      to: row.cleared_at,
    }));
  }

  /** The events of these kinds on the printers between two moments that did not fail, oldest first. */
  async events(
    printerIds: readonly string[],
    conditions: readonly PrinterLogEvent[],
    from: Date,
    to: Date,
  ): Promise<
    Array<{ printerId: string; condition: PrinterLogEvent; subject: string | null; at: Date }>
  > {
    if (printerIds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('printer_log')
      .select(['printer_id', 'condition', 'subject', 'raised_at'])
      .where('printer_id', 'in', [...printerIds])
      .where('condition', 'in', [...conditions])
      .where('failed', '=', false)
      .where('raised_at', '>=', from)
      .where('raised_at', '<=', to)
      .orderBy('raised_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      printerId: row.printer_id,
      condition: row.condition as PrinterLogEvent,
      subject: row.subject,
      at: row.raised_at,
    }));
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
    if (options.condition !== undefined) query = query.where('condition', '=', options.condition);
    if (options.failed !== undefined) query = query.where('failed', '=', options.failed);
    if (options.before !== undefined) {
      // A cursor that no longer exists compares with null: an empty page.
      query = query.where(
        sql<boolean>`(raised_at, id) < (select raised_at, id from printer_log where id = ${options.before})`,
      );
    }
    return (await query.execute()).map(toEntry);
  }
}
