import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, HeaterActionsTable } from './database.ts';

/** What a command to a heater was for (notifications plan R24). */
export type HeaterPurpose =
  | 'preheat'
  | 'start_cancelled'
  | 'visit_prep'
  | 'take_back'
  | 'person'
  | 'bed_measurement';

/** Where a person's command came from; the farm's own commands have none. */
export type HeaterVia = 'web' | 'bot';

/** Why the farm stopped following a command. */
export type HeaterEndReason =
  | 'reached'
  | 'changed'
  | 'print_started'
  | 'resumed'
  | 'spool_replaced'
  | 'taken_back'
  | 'offline'
  | 'gave_up';

/** One command to one heater, and how long the heater took to reach it (R24). */
export interface HeaterAction {
  id: string;
  printerId: string | null;
  printerName: string;
  runId: string | null;
  /** Klipper's object name: `extruder`, `extruder1`, `heater_bed`. */
  heater: string;
  heaterKind: 'nozzle' | 'bed' | 'other';
  purpose: HeaterPurpose;
  userId: string | null;
  via: HeaterVia | null;
  /** The target before the command. */
  foundC: number;
  setC: number;
  /** The temperature at the command. */
  actualC: number;
  setAt: Date;
  reachedAt: Date | null;
  endedAt: Date | null;
  /** Null while followed, and for a command that lowered the target. */
  endReason: HeaterEndReason | null;
}

/** A command as it is recorded: `endedAt` set for one the farm does not follow. */
export type HeaterActionInput = Omit<HeaterAction, 'id' | 'reachedAt' | 'endedAt' | 'endReason'> & {
  endedAt?: Date;
};

function toAction(row: Selectable<HeaterActionsTable>): HeaterAction {
  return {
    id: row.id,
    printerId: row.printer_id,
    printerName: row.printer_name,
    runId: row.run_id,
    heater: row.heater,
    heaterKind: row.heater_kind as HeaterAction['heaterKind'],
    purpose: row.purpose as HeaterPurpose,
    userId: row.user_id,
    via: row.via as HeaterVia | null,
    foundC: Number(row.found_c),
    setC: Number(row.set_c),
    actualC: Number(row.actual_c),
    setAt: row.set_at,
    reachedAt: row.reached_at,
    endedAt: row.ended_at,
    endReason: row.end_reason as HeaterEndReason | null,
  };
}

/** Every command to a heater, the farm's and a person's (notifications plan R24). Never pruned. */
export class HeaterActionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async record(input: HeaterActionInput): Promise<HeaterAction> {
    const row = await this.#db
      .insertInto('heater_actions')
      .values({
        printer_id: input.printerId,
        printer_name: input.printerName,
        run_id: input.runId,
        heater: input.heater,
        heater_kind: input.heaterKind,
        purpose: input.purpose,
        user_id: input.userId,
        via: input.via,
        found_c: input.foundC,
        set_c: input.setC,
        actual_c: input.actualC,
        set_at: input.setAt,
        ended_at: input.endedAt ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toAction(row);
  }

  async get(id: string): Promise<HeaterAction | null> {
    const row = await this.#db
      .selectFrom('heater_actions')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toAction(row);
  }

  /**
   * The nozzles a person switched off on the printer since `since`, each with the target it had
   * before the first such command (printer control spec 4.6); a nozzle that had none is left out.
   */
  async nozzlesSwitchedOff(
    printerId: string,
    since: Date,
  ): Promise<Array<{ heater: string; foundC: number }>> {
    const rows = await this.#db
      .selectFrom('heater_actions')
      .select(['heater', 'found_c'])
      .where('printer_id', '=', printerId)
      .where('purpose', '=', 'person')
      .where('heater_kind', '=', 'nozzle')
      .where('set_c', '=', 0)
      .where('found_c', '>', 0)
      .where('set_at', '>=', since)
      .orderBy('set_at')
      .execute();
    const found = new Map<string, number>();
    for (const row of rows) if (!found.has(row.heater)) found.set(row.heater, Number(row.found_c));
    return [...found].map(([heater, foundC]) => ({ heater, foundC }));
  }

  /**
   * The nozzles the farm heated for a visit since `since` and has not taken back: `visit_prep` rows
   * with no later `take_back` row of the same heater, oldest first. The farm ends its own rows once
   * the heater is hot, long before it takes the heat back, so a restart finds them here (R24).
   */
  async prepHeats(since: Date): Promise<HeaterAction[]> {
    const rows = await this.#db
      .selectFrom('heater_actions as heat')
      .selectAll('heat')
      .where('heat.purpose', '=', 'visit_prep')
      .where('heat.set_at', '>=', since)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('heater_actions as back')
              .select('back.id')
              .where('back.purpose', '=', 'take_back')
              .whereRef('back.printer_id', '=', 'heat.printer_id')
              .whereRef('back.heater', '=', 'heat.heater')
              .whereRef('back.set_at', '>=', 'heat.set_at'),
          ),
        ),
      )
      .orderBy('heat.set_at')
      .execute();
    return rows.map(toAction);
  }

  /**
   * The beds the farm heats for a printer that waits with no run (rethink spec 7.3a), set since
   * `since` with no later command to the same heater: what a stop of the server leaves on. The bed a
   * start heats has a run open at that moment, and is not one of them. One entry per printer, with
   * the highest temperature its beds were set to.
   */
  async waitHeats(since: Date): Promise<Array<{ printerId: string; bedTempC: number }>> {
    const rows = await this.#db
      .selectFrom('heater_actions')
      .distinctOn(['printer_id', 'heater'])
      .select(['printer_id', 'purpose', 'set_c'])
      .select(
        sql<boolean>`exists (
          select from print_runs run
          where run.printer_id = heater_actions.printer_id
            and run.created_at <= heater_actions.set_at
            and (run.state <> 'ended'
              or (run.reached_at->>'ended')::timestamptz >= heater_actions.set_at)
        )`.as('for_run'),
      )
      .where('set_at', '>=', since)
      .where('heater_kind', '=', 'bed')
      .where('printer_id', 'is not', null)
      .orderBy('printer_id')
      .orderBy('heater')
      .orderBy('set_at', 'desc')
      .execute();
    const heats = new Map<string, number>();
    for (const row of rows) {
      const setC = Number(row.set_c);
      if (row.printer_id === null || row.for_run || row.purpose !== 'preheat') continue;
      if (setC > 0) heats.set(row.printer_id, Math.max(heats.get(row.printer_id) ?? 0, setC));
    }
    return [...heats].map(([printerId, bedTempC]) => ({ printerId, bedTempC }));
  }

  /** The commands the farm still follows, oldest first. */
  async open(): Promise<HeaterAction[]> {
    const rows = await this.#db
      .selectFrom('heater_actions')
      .selectAll()
      .where('ended_at', 'is', null)
      .orderBy('set_at')
      .execute();
    return rows.map(toAction);
  }

  async reached(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('heater_actions')
      .set({ reached_at: at })
      .where('id', '=', id)
      .where('reached_at', 'is', null)
      .execute();
  }

  async end(id: string, at: Date, reason: HeaterEndReason): Promise<void> {
    await this.#db
      .updateTable('heater_actions')
      .set({ ended_at: at, end_reason: reason })
      .where('id', '=', id)
      .where('ended_at', 'is', null)
      .execute();
  }
}
