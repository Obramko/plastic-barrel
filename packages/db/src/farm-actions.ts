import type { FarmAction, NewFarmAction } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, FarmActionsTable } from './database.ts';

/**
 * The record of who cleared a plate, confirmed a check or replaced a spool, and from where
 * (notifications plan R3). Rows are kept for good.
 */
export class FarmActionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Records an action. Without a `runId` it takes the run on the printer: for a cleared plate the
   * run that waited on it, else the open one; for anything else the open run, else the one waiting.
   */
  async record(action: NewFarmAction): Promise<FarmAction> {
    const runId = action.runId ?? (await this.#runOn(action.printerId, action.kind));
    const row = await this.#db
      .insertInto('farm_actions')
      .values({
        kind: action.kind,
        printer_id: action.printerId,
        printer_name: action.printerName,
        location_id: action.locationId,
        run_id: runId,
        user_id: action.userId,
        via: action.via,
        at: action.at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toAction(row);
  }

  /** The actions at a location from `from` on, oldest first. */
  async since(locationId: string, from: Date): Promise<FarmAction[]> {
    const rows = await this.#db
      .selectFrom('farm_actions')
      .selectAll()
      .where('location_id', '=', locationId)
      .where('at', '>=', from)
      .orderBy('at')
      .orderBy('id')
      .execute();
    return rows.map(toAction);
  }

  /** The person's latest action at the location; null for none. */
  async lastBy(userId: string, locationId: string): Promise<FarmAction | null> {
    const row = await this.#db
      .selectFrom('farm_actions')
      .selectAll()
      .where('user_id', '=', userId)
      .where('location_id', '=', locationId)
      .orderBy('at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? null : toAction(row);
  }

  async #runOn(printerId: string | null, kind: FarmAction['kind']): Promise<string | null> {
    if (printerId === null) return null;
    const open = await this.#db
      .selectFrom('print_runs')
      .select('id')
      .where('printer_id', '=', printerId)
      .where('state', '<>', 'ended')
      .executeTakeFirst();
    // The newest ended run, while it has not settled, is the one on the plate.
    const ended = await this.#db
      .selectFrom('print_runs')
      .select(['id', 'settled_at'])
      .where('printer_id', '=', printerId)
      .where('state', '=', 'ended')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const waiting = ended !== undefined && ended.settled_at === null ? ended.id : null;
    return kind === 'plate_cleared' ? (waiting ?? open?.id ?? null) : (open?.id ?? waiting);
  }
}

function toAction(row: Selectable<FarmActionsTable>): FarmAction {
  return {
    id: row.id,
    kind: row.kind,
    printerId: row.printer_id,
    printerName: row.printer_name,
    locationId: row.location_id,
    runId: row.run_id,
    userId: row.user_id,
    via: row.via,
    at: row.at,
  };
}
