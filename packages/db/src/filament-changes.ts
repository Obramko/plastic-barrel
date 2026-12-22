import type { ChangeSpool, FilamentChange } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, FilamentChangesTable } from './database.ts';

/** The guided filament changes under way, at most one per printer (filament change design). */
export class FilamentChangeRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<FilamentChange[]> {
    const rows = await this.#db
      .selectFrom('filament_changes')
      .selectAll()
      .orderBy('started_at')
      .execute();
    return rows.map(toChange);
  }

  /** Writes the printer's change, in place of the one it had. */
  async save(change: FilamentChange): Promise<void> {
    const values = {
      tool: change.tool,
      step: change.step,
      failure: change.failure,
      attempt: change.attempt,
      temp_c: change.tempC,
      found_c: change.foundC,
      in_pause: change.inPause,
      from_auto: change.fromAuto,
      spool: change.spool === null ? null : JSON.stringify(change.spool),
      take_from_printer_id: change.takeFromPrinterId,
      recorded: change.recorded,
      old_out: change.oldOut,
      sensor_loaded: change.sensorLoaded,
      heat_off: change.heatOff,
      started_at: change.startedAt,
      started_by_user_id: change.startedBy.userId,
      started_by_name: change.startedBy.name,
      started_via: change.startedBy.via,
      acted_at: change.actedAt,
    };
    await this.#db
      .insertInto('filament_changes')
      .values({ printer_id: change.printerId, ...values })
      .onConflict((conflict) => conflict.column('printer_id').doUpdateSet(values))
      .execute();
  }

  async remove(printerId: string): Promise<void> {
    await this.#db.deleteFrom('filament_changes').where('printer_id', '=', printerId).execute();
  }
}

function toChange(row: Selectable<FilamentChangesTable>): FilamentChange {
  return {
    printerId: row.printer_id,
    tool: row.tool,
    step: row.step,
    failure: row.failure,
    attempt: row.attempt,
    tempC: row.temp_c,
    foundC: row.found_c,
    inPause: row.in_pause,
    fromAuto: row.from_auto,
    spool: row.spool as ChangeSpool | null,
    takeFromPrinterId: row.take_from_printer_id,
    recorded: row.recorded,
    oldOut: row.old_out,
    sensorLoaded: row.sensor_loaded,
    heatOff: row.heat_off,
    startedAt: row.started_at,
    startedBy: {
      userId: row.started_by_user_id,
      name: row.started_by_name,
      via: row.started_via,
    },
    actedAt: row.acted_at,
  };
}
