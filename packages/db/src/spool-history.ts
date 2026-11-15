import {
  type LoadedSpool,
  type SpoolChangeCause,
  type SpoolStretch,
  stretchesFromJobs,
} from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

type Held = LoadedSpool['spool'];

/** Whether a tool's open stretch already holds what a record says it holds. */
function same(
  row: { spool_id: string | null; manual_material: string | null; manual_colour: string | null },
  held: Held,
): boolean {
  if (held === null) return false;
  if ('id' in held) return row.spool_id === held.id;
  return row.manual_material === held.material && row.manual_colour === held.colour;
}

/**
 * Which spool sat on which printer and tool, from when to when (spec 4.5.13): a Spoolman spool or a
 * filament entered by hand.
 */
export class SpoolHistoryRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Records what the tools of an active printer hold at `at`: a spool other than the one on a tool
   * closes that tool's stretch and opens one, none closes it, the same spool changes nothing. Both
   * ends carry `cause`. A filament entered by hand counts as the same while its material and colour
   * stay. Tools left out of `loaded` are not touched. Returns the ids of the Spoolman spools whose
   * stretch it closed, each once; such a spool may still be on another tool.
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
        .select(['id', 'tool', 'spool_id', 'manual_material', 'manual_colour'])
        .where('printer_id', '=', printerId)
        .where('unloaded_at', 'is', null)
        .execute();
      for (const { tool, spool } of loaded) {
        const current = open.find((row) => row.tool === tool);
        if (current === undefined && spool === null) continue;
        if (current !== undefined && same(current, spool)) continue;
        if (current !== undefined) {
          await trx
            .updateTable('printer_spool_history')
            // A stretch never ends before it began, whatever order two clocks gave.
            .set({ unloaded_at: sql<Date>`greatest(${at}, loaded_at)`, unloaded_by: cause })
            .where('id', '=', current.id)
            .execute();
          if (current.spool_id !== null) unloaded.add(current.spool_id);
        }
        if (spool === null) continue;
        const byHand = !('id' in spool);
        await trx
          .insertInto('printer_spool_history')
          .values({
            printer_id: printerId,
            tool,
            spool_id: byHand ? null : spool.id,
            filament_id: byHand ? null : spool.filamentId,
            manual_material: byHand ? spool.material : null,
            manual_colour: byHand ? spool.colour : null,
            loaded_at: at,
            loaded_by: cause,
          })
          .execute();
      }
      return [...unloaded];
    });
  }

  /**
   * Builds the printer's past from its own job history once it is read (F161): the stretches of
   * `stretchesFromJobs` before its first live stretch, without a tool, both ends `history`, with the
   * filament `filamentOf` knows. A printer that already has such stretches, an archived one and one
   * whose history is not read yet get none. Returns how many it added.
   */
  async fillFromHistory(
    printerId: string,
    filamentOf: (spoolId: string) => string | null,
  ): Promise<number> {
    return this.#db.transaction().execute(async (trx) => {
      // The printer's row is locked, so this and a live record take turns.
      const printer = await trx
        .selectFrom('printers')
        .select('id')
        .where('id', '=', printerId)
        .where('archived_at', 'is', null)
        .where('history_imported_at', 'is not', null)
        .forUpdate()
        .executeTakeFirst();
      if (printer === undefined) return 0;
      const stretches = await trx
        .selectFrom('printer_spool_history')
        .select(['loaded_by', 'loaded_at'])
        .where('printer_id', '=', printerId)
        .execute();
      if (stretches.some((row) => row.loaded_by === 'history')) return 0;
      const first = stretches.reduce<Date | null>(
        (min, row) => (min === null || row.loaded_at < min ? row.loaded_at : min),
        null,
      );
      const jobs = await trx
        .selectFrom('printer_job_history')
        .select(['started_at', 'ended_at', 'printed_s', 'spool_ids'])
        .where('printer_id', '=', printerId)
        .execute();
      const past = stretchesFromJobs(
        jobs.map((job) => ({
          startedAt: job.started_at,
          endedAt: job.ended_at,
          printedS: job.printed_s,
          spoolIds: job.spool_ids,
        })),
        first,
      );
      if (past.length === 0) return 0;
      await trx
        .insertInto('printer_spool_history')
        .values(
          past.map((stretch) => ({
            printer_id: printerId,
            tool: null,
            spool_id: stretch.spoolId,
            filament_id: filamentOf(stretch.spoolId),
            loaded_at: stretch.loadedAt,
            loaded_by: 'history',
            unloaded_at: stretch.unloadedAt,
            unloaded_by: 'history',
          })),
        )
        .execute();
      return past.length;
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

  /** The printers each Spoolman spool stood on, by spool id, each printer once. */
  async printersBySpool(): Promise<Map<string, string[]>> {
    const rows = await this.#db
      .selectFrom('printer_spool_history')
      .select(['spool_id', 'printer_id'])
      .distinct()
      .where('spool_id', 'is not', null)
      .execute();
    const stood = new Map<string, string[]>();
    for (const row of rows) {
      if (row.spool_id === null) continue;
      stood.set(row.spool_id, [...(stood.get(row.spool_id) ?? []), row.printer_id]);
    }
    return stood;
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
      manual:
        row.manual_material === null
          ? null
          : { material: row.manual_material, colour: row.manual_colour ?? '' },
      loadedAt: row.loaded_at,
      loadedBy: row.loaded_by as SpoolChangeCause,
      unloadedAt: row.unloaded_at,
      unloadedBy: row.unloaded_by as SpoolChangeCause | null,
    }));
  }
}
