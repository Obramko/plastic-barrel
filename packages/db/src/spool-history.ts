import type { LoadedSpool, SpoolChangeCause, SpoolStretch } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** Which Spoolman spool sat on which printer and tool, from when to when (spec 4.5.13). */
export class SpoolHistoryRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Records what the tools of an active printer hold at `at`: a spool other than the one on a tool
   * closes that tool's stretch and opens one, none closes it, the same spool changes nothing. Both
   * ends carry `cause`. Tools left out of `loaded` are not touched. Returns the ids of the spools
   * whose stretch it closed, each once; such a spool may still be on another tool.
   */
  async record(
    printerId: string,
    loaded: LoadedSpool[],
    at: Date,
    cause: SpoolChangeCause,
  ): Promise<string[]> {
    return this.#db.transaction().execute(async (trx) => {
      const unloaded = new Set<string>();
      // The printer's row is locked, so two records for one printer take turns.
      const printer = await trx
        .selectFrom('printers')
        .select('id')
        .where('id', '=', printerId)
        .where('archived_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (printer === undefined) return [];
      const open = await trx
        .selectFrom('printer_spool_history')
        .select(['id', 'tool', 'spool_id'])
        .where('printer_id', '=', printerId)
        .where('unloaded_at', 'is', null)
        .execute();
      for (const { tool, spool } of loaded) {
        const current = open.find((row) => row.tool === tool);
        if (current?.spool_id === spool?.id) continue;
        if (current !== undefined) {
          await trx
            .updateTable('printer_spool_history')
            // A stretch never ends before it began, whatever order two clocks gave.
            .set({ unloaded_at: sql<Date>`greatest(${at}, loaded_at)`, unloaded_by: cause })
            .where('id', '=', current.id)
            .execute();
          unloaded.add(current.spool_id);
        }
        if (spool === null) continue;
        await trx
          .insertInto('printer_spool_history')
          .values({
            printer_id: printerId,
            tool,
            spool_id: spool.id,
            filament_id: spool.filamentId,
            loaded_at: at,
            loaded_by: cause,
          })
          .execute();
      }
      return [...unloaded];
    });
  }

  /** Whether a spool sits on any tool of any printer now: it has a stretch that is still open. */
  async isLoaded(spoolId: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('printer_spool_history')
      .select('id')
      .where('spool_id', '=', spoolId)
      .where('unloaded_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * The stretches of one printer or all of them that overlap `from`..`to` (either end open), in the
   * order they began.
   */
  async list(filter: { printerId?: string; from?: Date; to?: Date }): Promise<SpoolStretch[]> {
    let query = this.#db.selectFrom('printer_spool_history').selectAll();
    if (filter.printerId !== undefined) query = query.where('printer_id', '=', filter.printerId);
    if (filter.to !== undefined) query = query.where('loaded_at', '<', filter.to);
    const from = filter.from;
    if (from !== undefined) {
      query = query.where((eb) =>
        eb.or([eb('unloaded_at', 'is', null), eb('unloaded_at', '>', from)]),
      );
    }
    const rows = await query
      .orderBy('loaded_at')
      .orderBy(sql`tool nulls first`)
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      printerId: row.printer_id,
      tool: row.tool,
      spoolId: row.spool_id,
      filamentId: row.filament_id,
      loadedAt: row.loaded_at,
      loadedBy: row.loaded_by as SpoolChangeCause,
      unloadedAt: row.unloaded_at,
      unloadedBy: row.unloaded_by as SpoolChangeCause | null,
    }));
  }
}
