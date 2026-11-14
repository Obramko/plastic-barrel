import type {
  DecisionLog,
  LoggedDecision,
  LoggedDecisionKind,
  SchedulerMode,
} from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SchedulerDecisionLogTable } from './database.ts';

/** Which entries `list` answers, newest first. */
export interface DecisionLogQuery {
  printerId?: string;
  /** Entries decided at or after this instant. */
  from?: Date;
  /** Entries decided before this instant. */
  to?: Date;
  limit: number;
}

/** The scheduler's decision log (M3 plan Task 7.3): each printer's decision whenever it changes. */
export class SchedulerDecisionLogRepository implements DecisionLog {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async latest(): Promise<LoggedDecision[]> {
    const rows = await this.#db
      .selectFrom('scheduler_decision_log')
      .selectAll()
      .distinctOn('printer_id')
      .orderBy('printer_id')
      .orderBy('decided_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    return rows.map(toEntry);
  }

  async append(entries: LoggedDecision[]): Promise<void> {
    if (entries.length === 0) return;
    // A printer deleted while the run was deciding has nothing to log against.
    const known = new Set(
      (
        await this.#db
          .selectFrom('printers')
          .select('id')
          .where(
            'id',
            'in',
            entries.map((entry) => entry.printerId),
          )
          .execute()
      ).map((row) => row.id),
    );
    const rows = entries
      .filter((entry) => known.has(entry.printerId))
      .map((entry) => ({
        printer_id: entry.printerId,
        decided_at: entry.decidedAt,
        mode: entry.mode,
        kind: entry.kind,
        reason: entry.reason,
        plate_id: entry.plateId,
        plate_version_id: entry.versionId,
        order_id: entry.orderId,
        heat_at: entry.heatAt,
        print_at: entry.printAt,
        ends_at: entry.endsAt,
        awaits_confirmation: entry.awaitsConfirmation,
        explanation: JSON.stringify(entry.explanation),
      }));
    if (rows.length === 0) return;
    await this.#db.insertInto('scheduler_decision_log').values(rows).execute();
  }

  async prune(before: Date): Promise<number> {
    const result = await this.#db
      .deleteFrom('scheduler_decision_log')
      .where('decided_at', '<', before)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  /** Entries newest first, at most `limit`. */
  async list(query: DecisionLogQuery): Promise<LoggedDecision[]> {
    let select = this.#db.selectFrom('scheduler_decision_log').selectAll();
    if (query.printerId !== undefined) select = select.where('printer_id', '=', query.printerId);
    if (query.from !== undefined) select = select.where('decided_at', '>=', query.from);
    if (query.to !== undefined) select = select.where('decided_at', '<', query.to);
    const rows = await select
      .orderBy('decided_at', 'desc')
      .orderBy('id', 'desc')
      .limit(query.limit)
      .execute();
    return rows.map(toEntry);
  }
}

function toEntry(row: Selectable<SchedulerDecisionLogTable>): LoggedDecision {
  return {
    printerId: row.printer_id,
    decidedAt: row.decided_at,
    mode: row.mode as SchedulerMode,
    kind: row.kind as LoggedDecisionKind,
    reason: row.reason,
    plateId: row.plate_id,
    versionId: row.plate_version_id,
    orderId: row.order_id,
    heatAt: row.heat_at,
    printAt: row.print_at,
    endsAt: row.ends_at,
    awaitsConfirmation: row.awaits_confirmation,
    explanation: row.explanation as string[],
  };
}
