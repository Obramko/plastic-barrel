import { randomUUID } from 'node:crypto';
import {
  type AllocationLine,
  type BookChange,
  BookRuleError,
  type LotFilament,
  land,
  type MovementReason,
} from '@plastic-barrel/core';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';
import type { BookActor, OrderBookStore, Touched } from './order-book-store.ts';

/** A lot as stock pages read it. */
export interface StockLot {
  id: string;
  partId: string;
  batchId: string | null;
  count: number;
  producedAt: Date;
  filaments: Record<string, LotFilament>;
  originLotId: string | null;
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
  at: Date;
}

/** Free and reserved stock of one part. */
export interface StockSummary {
  partId: string;
  free: number;
  reserved: number;
}

function requireNote(note: string): void {
  if (note.trim() === '') throw new BookRuleError('note_required', 'A note is required');
}

/**
 * Stock lots and their movements (M2a spec 2.8). Every write goes through the order book's
 * transaction, so batches take what appears and every count is a sum of movements. Writes by hand
 * need a note and are refused while stock is off (plan R33); reads always work.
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

  /** Lots with parts in them, oldest first; `free` keeps only free or only held lots. */
  async lots(
    options: { partId?: string; batchId?: string; free?: boolean } = {},
  ): Promise<StockLot[]> {
    let query = this.#db.selectFrom('stock_lots').selectAll().where('count', '>', 0);
    if (options.partId !== undefined) query = query.where('part_id', '=', options.partId);
    if (options.batchId !== undefined) query = query.where('batch_id', '=', options.batchId);
    if (options.free === true) query = query.where('batch_id', 'is', null);
    if (options.free === false) query = query.where('batch_id', 'is not', null);
    const rows = await query.orderBy('produced_at').orderBy('seq').execute();
    return rows.map((row) => ({
      id: row.id,
      partId: row.part_id,
      batchId: row.batch_id,
      count: row.count,
      producedAt: row.produced_at,
      filaments: row.filaments as Record<string, LotFilament>,
      originLotId: row.origin_lot_id,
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
      at: row.created_at,
    }));
  }

  /** Adds a free lot by hand (`corrected`), with a note. */
  async addLot(
    input: { partId: string; count: number; filaments: Record<string, LotFilament>; note: string },
    actor: BookActor,
  ): Promise<Touched> {
    requireNote(input.note);
    const { touched } = await this.#store.transaction(
      async (book, apply) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        await apply(this.#newFreeLot(input.partId, input.count, input.filaments));
      },
      { ...actor, note: input.note },
    );
    return touched;
  }

  /** Corrects a lot by `delta` parts with a note; it cannot go below 0 (`below_zero`). */
  async correctLot(lotId: string, delta: number, note: string, actor: BookActor): Promise<Touched> {
    requireNote(note);
    const { touched } = await this.#store.transaction(
      async (book, apply, trx) => {
        if (book.stock === 'off') throw new BookRuleError('stock_off', 'Stock is switched off');
        const lot = await trx
          .selectFrom('stock_lots')
          .select(['count', 'batch_id'])
          .where('id', '=', lotId)
          .executeTakeFirst();
        if (lot === undefined) throw new BookRuleError('not_found', 'No such lot');
        if (lot.count + delta < 0) {
          throw new BookRuleError('below_zero', `The lot holds ${lot.count}; it cannot go below 0`);
        }
        const change: BookChange = {
          kind: 'move',
          fromLotId: delta < 0 ? lotId : null,
          toLotId: delta < 0 ? null : lotId,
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
   * Adds kits of a product as free stock (R23): one lot per BOM line of kits × quantity, every
   * colour unknown or the one named colour given, as `corrected` with the note.
   */
  async addKits(
    productId: string,
    kits: number,
    namedColourId: string | null,
    note: string,
    actor: BookActor,
  ): Promise<Touched> {
    requireNote(note);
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
          const filaments: Record<string, LotFilament> = Object.fromEntries(
            roles
              .filter((role) => role.part_id === line.part_id)
              .map((role) => [
                role.id,
                namedColourId === null
                  ? { kind: 'unknown' as const }
                  : { kind: 'named' as const, namedColourId },
              ]),
          );
          return this.#newFreeLot(line.part_id, kits * line.quantity, filaments);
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
            land(book, {
              ...line,
              filaments: input.filaments[line.partId] ?? {},
              producedAt: this.#store.clock.now(),
            }),
          );
        }
      },
      { ...actor, runId: input.runId },
      within,
    );
    return touched;
  }

  /**
   * Takes parts of a run back, as for a reject (plan R15): from the run's printed lots and the
   * lots split from them, newest first, never from boxed parts. Takes what it finds, up to `count`.
   * With `within` it happens in the caller's transaction, such as the one that changes a run's rejects.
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
          .select('stock_lots.id')
          .where('stock_movements.run_id', '=', input.runId)
          .where('stock_movements.reason', '=', 'printed')
          .where('stock_lots.part_id', '=', input.partId)
          .execute();
        const family = new Set(printed.map((row) => row.id));
        for (let grown = true; grown; ) {
          grown = false;
          const children = await trx
            .selectFrom('stock_lots')
            .select('id')
            .where('origin_lot_id', 'in', [...family])
            .execute();
          for (const child of children) {
            if (!family.has(child.id)) {
              family.add(child.id);
              grown = true;
            }
          }
          if (family.size === 0) break;
        }
        if (family.size === 0) return;
        const lots = await trx
          .selectFrom('stock_lots')
          .select(['id', 'count', 'batch_id'])
          .where('id', 'in', [...family])
          .where('count', '>', 0)
          .orderBy('seq', 'desc')
          .execute();
        let left = input.count;
        const changes: BookChange[] = [];
        for (const lot of lots) {
          if (left <= 0) break;
          const count = Math.min(left, lot.count);
          changes.push({
            kind: 'move',
            fromLotId: lot.id,
            toLotId: null,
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

  #newFreeLot(partId: string, count: number, filaments: Record<string, LotFilament>): BookChange[] {
    const id = `pending:lot:${randomUUID()}`;
    return [
      {
        kind: 'new_lot',
        lot: {
          id,
          partId,
          batchId: null,
          count: 0,
          producedAt: this.#store.clock.now(),
          filaments,
          originLotId: null,
        },
      },
      { kind: 'move', fromLotId: null, toLotId: id, count, reason: 'corrected', batchId: null },
    ];
  }
}
