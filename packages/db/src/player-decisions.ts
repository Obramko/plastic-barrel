import type { Kysely, Selectable } from 'kysely';
import type { Database, PlayerDecisionsTable } from './database.ts';

/** What happened to a decision (scheduler rethink spec 11.3, 12.2). */
export type PlayerDecisionOutcome = 'started' | 'waiting' | 'dropped' | 'none';

/** One line of the scheduler's decision log. */
export interface PlayerDecisionEntry {
  id: string;
  at: Date;
  scheduler: string;
  /** True when the farm acted on it; false for a decision only shown. */
  acted: boolean;
  printerId: string | null;
  printerName: string;
  kind: 'start' | 'nothing';
  queueId: string | null;
  rowId: string | null;
  plateId: string | null;
  versionId: string | null;
  sentence: string;
  reasons: unknown;
  input: unknown;
  outcome: PlayerDecisionOutcome;
  outcomeReason: string | null;
}

function toEntry(row: Selectable<PlayerDecisionsTable>): PlayerDecisionEntry {
  return {
    id: row.id,
    at: row.at,
    scheduler: row.scheduler,
    acted: row.acted,
    printerId: row.printer_id,
    printerName: row.printer_name,
    kind: row.kind as PlayerDecisionEntry['kind'],
    queueId: row.queue_id,
    rowId: row.row_id,
    plateId: row.plate_id,
    versionId: row.version_id,
    sentence: row.sentence,
    reasons: row.reasons,
    input: row.input,
    outcome: row.outcome as PlayerDecisionOutcome,
    outcomeReason: row.outcome_reason,
  };
}

/** The scheduler's decision log, kept 30 days (spec 12.2). */
export class PlayerDecisionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(entry: Omit<PlayerDecisionEntry, 'id'>): Promise<string> {
    const row = await this.#db
      .insertInto('player_decisions')
      .values({
        at: entry.at,
        scheduler: entry.scheduler,
        acted: entry.acted,
        printer_id: entry.printerId,
        printer_name: entry.printerName,
        kind: entry.kind,
        queue_id: entry.queueId,
        row_id: entry.rowId,
        plate_id: entry.plateId,
        version_id: entry.versionId,
        sentence: entry.sentence,
        reasons: JSON.stringify(entry.reasons),
        input: JSON.stringify(entry.input),
        outcome: entry.outcome,
        outcome_reason: entry.outcomeReason,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** Decisions newest first: of one printer, before a moment, at most `limit`. */
  async list(filter: {
    printerId?: string;
    before?: Date;
    limit: number;
  }): Promise<PlayerDecisionEntry[]> {
    let query = this.#db.selectFrom('player_decisions').selectAll();
    if (filter.printerId !== undefined) query = query.where('printer_id', '=', filter.printerId);
    if (filter.before !== undefined) query = query.where('at', '<', filter.before);
    const rows = await query
      .orderBy('at', 'desc')
      .orderBy('seq', 'desc')
      .limit(filter.limit)
      .execute();
    return rows.map(toEntry);
  }

  /** Deletes what is older than `olderThan`; returns how many. */
  async prune(olderThan: Date): Promise<number> {
    const result = await this.#db
      .deleteFrom('player_decisions')
      .where('at', '<', olderThan)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}
