import type {
  DecisionLog,
  LoggedDecision,
  LoggedDecisionKind,
  PersonPick,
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

  async appendPick(pick: PersonPick): Promise<void> {
    // A printer deleted meanwhile has nothing to log against.
    await this.#db
      .insertInto('scheduler_person_picks')
      .columns([
        'printer_id',
        'picked_at',
        'picked_by_id',
        'picked_by_name',
        'kind',
        'plate_id',
        'scheduler_plate_id',
        'matched',
      ])
      .expression((eb) =>
        eb
          .selectFrom('printers')
          .select([
            'id',
            eb.val(pick.pickedAt).as('picked_at'),
            eb.val(pick.by.userId).as('picked_by_id'),
            eb.val(pick.by.username).as('picked_by_name'),
            eb.val(pick.kind).as('kind'),
            eb.val(pick.plateId).as('plate_id'),
            eb.val(pick.schedulerPlateId).as('scheduler_plate_id'),
            eb.val(pick.matched).as('matched'),
          ])
          .where('id', '=', pick.printerId),
      )
      .execute();
  }

  /** People's picks, newest first. */
  async picks(query: DecisionLogQuery): Promise<PersonPick[]> {
    let select = this.#db.selectFrom('scheduler_person_picks').selectAll();
    if (query.printerId !== undefined) select = select.where('printer_id', '=', query.printerId);
    if (query.from !== undefined) select = select.where('picked_at', '>=', query.from);
    if (query.to !== undefined) select = select.where('picked_at', '<', query.to);
    const rows = await select
      .orderBy('picked_at', 'desc')
      .orderBy('id', 'desc')
      .limit(query.limit)
      .execute();
    return rows.map((row) => ({
      printerId: row.printer_id,
      pickedAt: row.picked_at,
      by: { userId: row.picked_by_id, username: row.picked_by_name },
      kind: row.kind as PersonPick['kind'],
      plateId: row.plate_id,
      schedulerPlateId: row.scheduler_plate_id,
      matched: row.matched,
    }));
  }

  async prune(before: Date): Promise<number> {
    await this.#db.deleteFrom('scheduler_person_picks').where('picked_at', '<', before).execute();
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
