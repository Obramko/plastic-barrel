import {
  type AllocationLine,
  type BookChange,
  BookRuleError,
  type CountStep,
  colourGroups,
  countSteps,
  type FreeTake,
  freePartsTaken,
  type LotCount,
  type LotFilament,
  land,
  lotColourKey,
  lotCountChanges,
  lotFilaments,
  type MovementReason,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';
import type { BookActor, OrderBookStore, Touched } from './order-book-store.ts';

/** A lot as stock pages read it: how many parts of one part, filaments and holder there are. */
export interface StockLot {
  id: string;
  partId: string;
  batchId: string | null;
  count: number;
  filaments: Record<string, LotFilament>;
}

/** A movement of a lot, for the history. */
export interface StockMovement {
  id: string;
  lotId: string;
  partId: string;
  delta: number;
  reason: MovementReason;
  batchId: string | null;
  orderId: string | null;
  runId: string | null;
  userId: string | null;
  note: string;
  /**
   * For a count made by hand: how many there were and how many the person counted, of the whole
   * part (`part`, F192) or of this movement's lot (`lot`, F198).
   */
  counted: { from: number; to: number; scope: 'part' | 'lot' } | null;
  at: Date;
}

/** Free and reserved stock of one part. */
export interface StockSummary {
  partId: string;
  free: number;
  reserved: number;
}

/**
 * A count a person made of a part: the whole part or some of its colours, free and held together
 * (F192), or some of its lots, each the free parts of a colour or one batch's parts of a colour
 * (F198). A whole-part count that goes up adds to `filaments`, by default the one colour the part
 * has on hand, else an unknown colour.
 */
export type StockCount =
  | { count: number; filaments?: Record<string, LotFilament>; note?: string }
  | {
      colours: Array<{ filaments: Record<string, LotFilament>; count: number }>;
      note?: string;
    }
  | {
      lots: LotCount[];
      note?: string;
    };

/**
 * Stock lots and their movements (M2a spec 2.8). Every write goes through the order book's
 * transaction, so batches take what appears and every count is a sum of movements. Writes by hand
 * take an optional note and are refused while stock is off (plan R33); reads always work.
 */
export class StockRepository {
  readonly #db: Kysely<Database>;
  readonly #store: OrderBookStore;

  constructor(db: Kysely<Database>, store: OrderBookStore) {
    this.#db = db;
    this.#store = store;
  }

  async summary(): Promise<StockSummary[]> {
    const rows = await this.#db
      .selectFrom('stock_lots')
      .select(['part_id', 'batch_id', 'count'])
      .where('count', '>', 0)
      .execute();
    const byPart = new Map<string, StockSummary>();
    for (const row of rows) {
      const entry = byPart.get(row.part_id) ?? { partId: row.part_id, free: 0, reserved: 0 };
      if (row.batch_id === null) entry.free += row.count;
      else entry.reserved += row.count;
      byPart.set(row.part_id, entry);
    }
    return [...byPart.values()].sort((a, b) => a.partId.localeCompare(b.partId));
  }

  /**
   * Lots with parts in them: free lots first, then lots of batches in the order the batches opened,
   * the larger first within each; `free` keeps only free or only held lots. `db` reads in a
   * transaction.
   */
  async lots(
    options: { partId?: string; batchId?: string; free?: boolean } = {},
    db: Kysely<Database> | Transaction<Database> = this.#db,
  ): Promise<StockLot[]> {
    let query = db
      .selectFrom('stock_lots')
      .leftJoin('batches', 'batches.id', 'stock_lots.batch_id')
      .select([
        'stock_lots.id',
        'stock_lots.part_id',
        'stock_lots.batch_id',
        'stock_lots.count',
        'stock_lots.filaments',
      ])
      .where('stock_lots.count', '>', 0);
    if (options.partId !== undefined)
      query = query.where('stock_lots.part_id', '=', options.partId);
    if (options.batchId !== undefined)
      query = query.where('stock_lots.batch_id', '=', options.batchId);
    if (options.free === true) query = query.where('stock_lots.batch_id', 'is', null);
    if (options.free === false) query = query.where('stock_lots.batch_id', 'is not', null);
    const rows = await query
      .orderBy(sql`batches.opened_at nulls first`)
      .orderBy('batches.number')
      .orderBy('stock_lots.count', 'desc')
      .orderBy('stock_lots.id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      partId: row.part_id,
      batchId: row.batch_id,
      count: row.count,
      filaments: row.filaments as Record<string, LotFilament>,
    }));
  }

  /** Movements, newest first, narrowed to a part, a lot, a batch or an order; `before` pages. */
  async movements(options: {
    partId?: string;
    lotId?: string;
    batchId?: string;
    orderId?: string;
    before?: Date;
    limit: number;
  }): Promise<StockMovement[]> {
    let query = this.#db
      .selectFrom('stock_movements')
      .innerJoin('stock_lots', 'stock_lots.id', 'stock_movements.lot_id')
      .leftJoin('batches', 'batches.id', 'stock_movements.batch_id')
      .select([
        'stock_movements.id',
        'stock_movements.lot_id',
        'stock_lots.part_id',
        'stock_movements.delta',
        'stock_movements.reason',
        'stock_movements.batch_id',
        'batches.order_id',
        'stock_movements.run_id',
        'stock_movements.user_id',
        'stock_movements.note',
        'stock_movements.counted_from',
        'stock_movements.counted_to',
        'stock_movements.counted_scope',
        'stock_movements.created_at',
      ]);
    if (options.partId !== undefined)
      query = query.where('stock_lots.part_id', '=', options.partId);
    if (options.lotId !== undefined)
      query = query.where('stock_movements.lot_id', '=', options.lotId);
    if (options.batchId !== undefined)
      query = query.where('stock_movements.batch_id', '=', options.batchId);
    if (options.orderId !== undefined)
      query = query.where('batches.order_id', '=', options.orderId);
    if (options.before !== undefined)
      query = query.where('stock_movements.created_at', '<', options.before);
    const rows = await query
      .orderBy('stock_movements.created_at', 'desc')
      .orderBy('stock_movements.seq', 'desc')
      .limit(options.limit)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      lotId: row.lot_id,
      partId: row.part_id,
      delta: row.delta,
      reason: row.reason,
      batchId: row.batch_id,
      orderId: row.order_id,
      runId: row.run_id,
      userId: row.user_id,
      note: row.note,
      counted:
        row.counted_from === null || row.counted_to === null
          ? null
          : { from: row.counted_from, to: row.counted_to, scope: row.counted_scope ?? 'part' },
      at: row.created_at,
    }));
  }

  /** Adds parts to the free lot of their filaments by hand (`corrected`). */
  async addLot(
    input: { partId: string; count: number; filaments: Record<string, LotFilament>; note?: string },
    actor: BookActor,
  ): Promise<Touched> {
    const { touched } = await this.#store.transaction(
      async (book, apply) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        await apply(this.#addFree(input.partId, input.count, input.filaments));
      },
      { ...actor, note: input.note?.trim() ?? '' },
    );
    return touched;
  }

  /** Corrects a lot by `delta` parts; it cannot go below 0 (`below_zero`). */
  async correctLot(lotId: string, delta: number, note: string, actor: BookActor): Promise<Touched> {
    const { touched } = await this.#store.transaction(
      async (book, apply, trx) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        const lot = await trx
          .selectFrom('stock_lots')
          .select(['count', 'batch_id', 'part_id', 'filaments'])
          .where('id', '=', lotId)
          .executeTakeFirst();
        if (lot === undefined) throw new BookRuleError('not_found', 'No such lot');
        if (lot.count + delta < 0) {
          throw new BookRuleError('below_zero', `The lot holds ${lot.count}; it cannot go below 0`);
        }
        const key = {
          partId: lot.part_id,
          batchId: lot.batch_id,
          filaments: lot.filaments as Record<string, LotFilament>,
        };
        const change: BookChange = {
          kind: 'move',
          from: delta < 0 ? key : null,
          to: delta < 0 ? null : key,
          count: Math.abs(delta),
          reason: 'corrected',
          batchId: lot.batch_id,
        };
        await apply([change]);
      },
      { ...actor, note },
    );
    return touched;
  }

  /**
   * Sets a part to the count a person made (F192), as `corrected` movements that remember the
   * part's total before and after. More parts go to free stock; fewer come out of free stock first,
   * then out of lots of batches, the newest batch first (`countSteps`). A count per colour leaves
   * the part's other colours alone; naming a colour twice is `duplicate_colour`.
   */
  async setCount(partId: string, counted: StockCount, actor: BookActor): Promise<Touched> {
    if ('lots' in counted) return this.#setLotCounts(partId, counted, actor);
    const lines = 'colours' in counted ? counted.colours : [counted];
    if (lines.some((line) => !Number.isInteger(line.count) || line.count < 0)) {
      throw new BookRuleError('below_zero', 'A count is a whole number of 0 or more');
    }
    const { touched } = await this.#store.transaction(
      async (book, apply, trx) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        const part = await trx
          .selectFrom('parts')
          .select('id')
          .where('id', '=', partId)
          .executeTakeFirst();
        if (part === undefined) throw new BookRuleError('not_found', 'No such part');
        const lots = await this.lots({ partId }, trx);
        const before = lots.reduce((sum, lot) => sum + lot.count, 0);
        const steps: CountStep[] = [];
        if ('colours' in counted) {
          const keys = counted.colours.map((line) => lotColourKey(line.filaments));
          if (new Set(keys).size !== keys.length) {
            throw new BookRuleError('duplicate_colour', 'A colour is counted twice');
          }
          for (const line of counted.colours) {
            const key = lotColourKey(line.filaments);
            const same = lots.filter((lot) => lotColourKey(lot.filaments) === key);
            steps.push(...countSteps(same, line.count, line.filaments));
          }
        } else {
          const groups = colourGroups(lots);
          const only = groups.length === 1 ? groups[0]?.filaments : undefined;
          steps.push(...countSteps(lots, counted.count, counted.filaments ?? only ?? {}));
        }
        if (steps.length === 0) return;
        const after = before + steps.reduce((sum, step) => sum + step.delta, 0);
        await apply(
          steps.map((step) => {
            const key = { partId, batchId: step.batchId, filaments: lotFilaments(step.filaments) };
            return {
              kind: 'move',
              from: step.delta < 0 ? key : null,
              to: step.delta < 0 ? null : key,
              count: Math.abs(step.delta),
              reason: 'corrected',
              batchId: step.batchId,
              counted: { from: before, to: after, scope: 'part' as const },
            };
          }),
        );
      },
      { ...actor, note: counted.note?.trim() ?? '' },
    );
    return touched;
  }

  /**
   * Sets lots of a part to the counts a person made (F198): the free parts of a colour, or one
   * batch's parts of a colour, each moved alone (`lotCountChanges`). Lots left out stay as they
   * are. Open batches then take free parts as after any write (spec 3.3).
   */
  async #setLotCounts(
    partId: string,
    counted: Extract<StockCount, { lots: unknown }>,
    actor: BookActor,
  ): Promise<Touched> {
    const { touched } = await this.#store.transaction(
      async (book, apply, trx) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        await this.#requirePart(partId, trx);
        const changes = lotCountChanges(book, partId, counted.lots);
        if (changes.length > 0) await apply(changes);
      },
      { ...actor, note: counted.note?.trim() ?? '' },
    );
    return touched;
  }

  /**
   * What setting lots of a part to counts would do with its free parts, without writing: the free
   * parts open batches would take right after (spec 3.3), so a person can put them in the batch's
   * box before saving (F198). Refuses as `setCount` does.
   */
  async previewLotCounts(partId: string, lines: LotCount[]): Promise<FreeTake[]> {
    await this.#requirePart(partId, this.#db);
    const { book, settling } = await this.#store.preview((before) => {
      if (before.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
      return lotCountChanges(before, partId, lines);
    });
    return freePartsTaken(book, settling, partId);
  }

  async #requirePart(partId: string, db: Kysely<Database> | Transaction<Database>): Promise<void> {
    const part = await db
      .selectFrom('parts')
      .select('id')
      .where('id', '=', partId)
      .executeTakeFirst();
    if (part === undefined) throw new BookRuleError('not_found', 'No such part');
  }

  /**
   * Adds kits of a product as free stock (R23): kits × quantity of each BOM line to the free lot of
   * its part, every colour unknown or the one named colour given, as `corrected`.
   */
  async addKits(
    productId: string,
    kits: number,
    namedColourId: string | null,
    note: string,
    actor: BookActor,
  ): Promise<Touched> {
    const { touched } = await this.#store.transaction(
      async (book, apply, trx) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        const lines = await trx
          .selectFrom('bom_lines')
          .select(['part_id', 'quantity'])
          .where('product_id', '=', productId)
          .execute();
        if (lines.length === 0)
          throw new BookRuleError('not_found', 'No such product, or it has no parts');
        const roles = await trx
          .selectFrom('part_roles')
          .select(['id', 'part_id'])
          .where(
            'part_id',
            'in',
            lines.map((line) => line.part_id),
          )
          .execute();
        const changes = lines.flatMap((line) => {
          // An unknown colour is a role left out (spec 2.8).
          const filaments: Record<string, LotFilament> =
            namedColourId === null
              ? {}
              : Object.fromEntries(
                  roles
                    .filter((role) => role.part_id === line.part_id)
                    .map((role) => [role.id, { kind: 'named' as const, namedColourId }]),
                );
          return this.#addFree(line.part_id, kits * line.quantity, filaments);
        });
        await apply(changes);
      },
      { ...actor, note },
    );
    return touched;
  }

  /**
   * Records the good parts of a print run (plan R29): each allocation line in order lands by spec
   * 3.4, and parts the run allocated to no batch come last, as free stock. Works with stock off.
   * With `within` it lands in the caller's transaction, such as the one that settles the run (M2c R7).
   */
  async recordGoodParts(
    input: {
      runId: string;
      lines: AllocationLine[];
      filaments: Record<string, Record<string, LotFilament>>;
    },
    actor: BookActor,
    within?: Transaction<Database>,
  ): Promise<Touched> {
    const ordered = [
      ...input.lines.filter((line) => line.batchId !== null),
      ...input.lines.filter((line) => line.batchId === null),
    ];
    const { touched } = await this.#store.transaction(
      async (start, apply, trx) => {
        const run = await trx
          .selectFrom('print_runs')
          .select('id')
          .where('id', '=', input.runId)
          .executeTakeFirst();
        if (run === undefined) throw new BookRuleError('not_found', 'No such run');
        let book = start;
        for (const line of ordered) {
          book = await apply(
            land(book, { ...line, filaments: input.filaments[line.partId] ?? {} }),
          );
        }
      },
      { ...actor, runId: input.runId },
      within,
    );
    return touched;
  }

  /**
   * Takes parts of a run back, as for a reject (plan R15, M2a spec 9.2): from lots of the same part
   * and filaments, first those the run's parts landed in, the latest landing first, then the free
   * lot, then lots of other batches that are not closed; never boxed parts. Takes what it finds, up
   * to `count`. With `within` it happens in the caller's transaction, such as the one that changes a
   * run's rejects.
   */
  async takeBack(
    input: { runId: string; partId: string; count: number },
    actor: BookActor,
    within?: Transaction<Database>,
  ): Promise<Touched & { taken: number }> {
    let taken = 0;
    const { touched } = await this.#store.transaction(
      async (_book, apply, trx) => {
        const printed = await trx
          .selectFrom('stock_movements')
          .innerJoin('stock_lots', 'stock_lots.id', 'stock_movements.lot_id')
          .select(['stock_lots.id', 'stock_lots.filaments'])
          .where('stock_movements.run_id', '=', input.runId)
          .where('stock_movements.reason', '=', 'printed')
          .where('stock_lots.part_id', '=', input.partId)
          .orderBy('stock_movements.seq', 'desc')
          .execute();
        if (printed.length === 0) return;
        const landed = [...new Set(printed.map((row) => row.id))];
        const filaments = [
          ...new Set(
            printed.map((row) =>
              JSON.stringify(lotFilaments(row.filaments as Record<string, LotFilament>)),
            ),
          ),
        ];
        const lots = await trx
          .selectFrom('stock_lots')
          .leftJoin('batches', 'batches.id', 'stock_lots.batch_id')
          .select([
            'stock_lots.id',
            'stock_lots.count',
            'stock_lots.batch_id',
            'stock_lots.filaments',
          ])
          .where('stock_lots.part_id', '=', input.partId)
          .where('stock_lots.count', '>', 0)
          .where((eb) =>
            eb.or([eb('batches.state', 'is', null), eb('batches.state', '<>', 'closed')]),
          )
          .where(
            'stock_lots.filaments',
            'in',
            filaments.map((f) => sql<unknown>`${f}::jsonb`),
          )
          .execute();
        const rank = (lot: { id: string; batch_id: string | null }) => {
          const at = landed.indexOf(lot.id);
          if (at >= 0) return at;
          return landed.length + (lot.batch_id === null ? 0 : 1);
        };
        lots.sort((a, b) => rank(a) - rank(b));
        let left = input.count;
        const changes: BookChange[] = [];
        for (const lot of lots) {
          if (left <= 0) break;
          const count = Math.min(left, lot.count);
          changes.push({
            kind: 'move',
            from: {
              partId: input.partId,
              batchId: lot.batch_id,
              filaments: lot.filaments as Record<string, LotFilament>,
            },
            to: null,
            count,
            reason: 'corrected',
            batchId: lot.batch_id,
          });
          left -= count;
        }
        await apply(changes);
        taken = input.count - left;
      },
      { ...actor, runId: input.runId },
      within,
    );
    return { ...touched, taken };
  }

  #addFree(partId: string, count: number, filaments: Record<string, LotFilament>): BookChange[] {
    return [
      {
        kind: 'move',
        from: null,
        to: { partId, batchId: null, filaments: lotFilaments(filaments) },
        count,
        reason: 'corrected',
        batchId: null,
      },
    ];
  }
}
