import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** Why a printer could not print: out of reach, Klipper in error, or out of service. */
export type DowntimeKind = 'offline' | 'error' | 'out_of_service';

/** A span still open: the printer has not come back from it yet. */
export interface OpenDowntime {
  printerId: string;
  kind: DowntimeKind;
  started: Date;
}

/** When each printer could not print, kept as spans for the statistics per printer. */
export class PrinterDowntimeRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The spans still open, for every printer. */
  async open(): Promise<OpenDowntime[]> {
    const rows = await this.#db
      .selectFrom('printer_downtime')
      .select(['printer_id', 'kind', 'started_at'])
      .where('ended_at', 'is', null)
      .execute();
    return rows.map((row) => ({
      printerId: row.printer_id,
      kind: row.kind,
      started: row.started_at,
    }));
  }

  /** Opens a span of the kind at `at`, unless one is open already. */
  async begin(printerId: string, kind: DowntimeKind, at: Date): Promise<void> {
    await this.#db
      .insertInto('printer_downtime')
      .values({ printer_id: printerId, kind, started_at: at })
      .onConflict((oc) =>
        oc.columns(['printer_id', 'kind']).where('ended_at', 'is', null).doNothing(),
      )
      .execute();
  }

  /** Closes the open span of the kind at `at`; nothing when none is open. */
  async end(printerId: string, kind: DowntimeKind, at: Date): Promise<void> {
    await this.#db
      .updateTable('printer_downtime')
      .set({ ended_at: at })
      .where('printer_id', '=', printerId)
      .where('kind', '=', kind)
      .where('ended_at', 'is', null)
      .execute();
  }
}
