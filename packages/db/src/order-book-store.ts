import {
  applyChanges,
  type BookChange,
  type BookLot,
  type Clock,
  type LotFilament,
  type LotKey,
  lotFilaments,
  NO_RUNNING_WORK,
  type OrderBook,
  type RunningWork,
  type SpoolmanFilament,
  settleBook,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';
import { readOrders } from './orders.ts';

/** Who makes a change: the person, a note for the history and, for a print run, its id. */
export interface BookActor {
  userId: string | null;
  note?: string;
  runId?: string | null;
}

/** What a transaction touched: the orders and parts whose counts or states changed (plan R26). */
export interface Touched {
  orderIds: string[];
  partIds: string[];
}

/** The fixed key of the order book's advisory lock (plan R8). */
const BOOK_LOCK = 2_026_110_401;

export interface OrderBookStoreOptions {
  clock: Clock;
  /** The farm's Spoolman filaments, for the colour rules; null when unknown. */
  filaments?: () => Promise<SpoolmanFilament[] | null>;
  /** Parts that running prints will deliver (plan R14); none until M2b. */
  running?: RunningWork;
}

/**
 * Applies the order book's rules to the database (plan R8): one advisory lock for every write that
 * changes lots, batches or order state, the book loaded under it, the caller's changes applied, then
 * `settleBook` until nothing changes, all in one transaction.
 */
export class OrderBookStore {
  readonly #db: Kysely<Database>;
  readonly #clock: Clock;
  #filaments: () => Promise<SpoolmanFilament[] | null>;
  readonly #running: RunningWork;

  constructor(db: Kysely<Database>, options: OrderBookStoreOptions) {
    this.#db = db;
    this.#clock = options.clock;
    this.#filaments = options.filaments ?? (async () => null);
    this.#running = options.running ?? NO_RUNNING_WORK;
  }

  get clock(): Clock {
    return this.#clock;
  }

  /** The database the book lives in, for readers built beside the store. */
  get database(): Kysely<Database> {
    return this.#db;
  }

  /** The order book as it is now, read without the lock; for reads that compute counts. */
  async read(): Promise<OrderBook> {
    return loadBook(this.#db, await this.#filaments());
  }

  /**
   * What the book would do with `changes` without writing anything: the book after them and the
   * changes that would settle it. Read without the lock, so a write in between may differ.
   */
  async preview(
    changes: (book: OrderBook) => BookChange[],
  ): Promise<{ book: OrderBook; settling: BookChange[] }> {
    const before = await this.read();
    const book = applyChanges(before, changes(before));
    const open = book.batches.filter((b) => b.state === 'open').map((b) => b.id);
    const running = await this.#running.forBatches(open);
    return { book, settling: settleBook(book, running, this.#clock.now()) };
  }

  /** Sets where the farm's Spoolman filaments come from, once the server has its directory. */
  useFilaments(filaments: () => Promise<SpoolmanFilament[] | null>): void {
    this.#filaments = filaments;
  }

  /**
   * Runs `work` under the lock with the current book. `apply` writes changes and gives the book as
   * it is after them. After `work`, the book settles. Returns what `work` returned and what was
   * touched. With `within`, all of it happens in the caller's transaction, which commits it.
   */
  async transaction<T>(
    work: (
      book: OrderBook,
      apply: (changes: BookChange[]) => Promise<OrderBook>,
      trx: Transaction<Database>,
    ) => Promise<T>,
    actor: BookActor,
    within?: Transaction<Database>,
  ): Promise<{ result: T; touched: Touched }> {
    const filaments = await this.#filaments();
    const run = async (trx: Transaction<Database>) => {
      await sql`select pg_advisory_xact_lock(${BOOK_LOCK})`.execute(trx);
      const touched = { orderIds: new Set<string>(), partIds: new Set<string>() };
      const apply = async (changes: BookChange[]) => {
        await applyToDatabase(trx, changes, actor, this.#clock.now(), touched);
        return loadBook(trx, filaments);
      };
      const result = await work(await loadBook(trx, filaments), apply, trx);
      const book = await loadBook(trx, filaments);
      const open = book.batches.filter((b) => b.state === 'open').map((b) => b.id);
      const running = await this.#running.forBatches(open, trx);
      await apply(settleBook(book, running, this.#clock.now()));
      return {
        result,
        touched: { orderIds: [...touched.orderIds], partIds: [...touched.partIds] },
      };
    };
    return within === undefined ? this.#db.transaction().execute(run) : run(within);
  }
}

/** Loads the whole order book under the lock. Lots at 0 are left out; they only keep history. */
export async function loadBook(
  db: Kysely<Database> | Transaction<Database>,
  filaments: SpoolmanFilament[] | null,
): Promise<OrderBook> {
  const orderRows = await db.selectFrom('orders').selectAll().orderBy('created_at').execute();
  const orders = await readOrders(db, orderRows);
  const lots = await db.selectFrom('stock_lots').selectAll().where('count', '>', 0).execute();
  const queues = await db.selectFrom('queues').select(['id', 'priority']).execute();
  const productIds = [
    ...new Set(orders.flatMap((o) => (o.target.kind === 'product' ? [o.target.productId] : []))),
  ];
  const lines =
    productIds.length === 0
      ? []
      : await db
          .selectFrom('bom_lines')
          .selectAll()
          .where('product_id', 'in', productIds)
          .execute();
  const named = await db.selectFrom('colour_filaments').selectAll().execute();
  const namedFilaments = new Map<string, string[]>();
  for (const row of named) {
    namedFilaments.set(row.named_colour_id, [
      ...(namedFilaments.get(row.named_colour_id) ?? []),
      row.filament_id,
    ]);
  }
  const namedOf = new Map(named.map((row) => [row.filament_id, row.named_colour_id]));
  const settings = await db
    .selectFrom('farm_settings')
    .select(['key', 'value'])
    .where('key', 'in', ['colourMatchDeltaE', 'stockFeature'])
    .execute();
  // jsonb arrives parsed.
  const farm = Object.fromEntries(settings.map((row) => [row.key, row.value as unknown]));
  const orderDeltaE = await db
    .selectFrom('setting_values')
    .select(['target_id', 'value'])
    .where('level', '=', 'order')
    .where('key', '=', 'colourMatchDeltaE')
    .execute();
  const deltaE = new Map(orderDeltaE.map((row) => [row.target_id, Number(row.value)]));
  const farmDeltaE = typeof farm.colourMatchDeltaE === 'number' ? farm.colourMatchDeltaE : 5;
  return {
    orders,
    batches: orders.flatMap((o) => o.batches),
    lots: lots.map(
      (row): BookLot => ({
        partId: row.part_id,
        batchId: row.batch_id,
        count: row.count,
        filaments: row.filaments as Record<string, LotFilament>,
      }),
    ),
    queuePriority: Object.fromEntries(queues.map((q) => [q.id, q.priority])),
    bom: Object.fromEntries(
      productIds.map((id) => [
        id,
        lines
          .filter((line) => line.product_id === id)
          .map((line) => ({
            partId: line.part_id,
            quantity: line.quantity,
            margin:
              line.margin_kind === null || line.margin_value === null
                ? null
                : { kind: line.margin_kind, value: line.margin_value },
          })),
      ]),
    ),
    world: (orderId) => ({ namedFilaments, filaments, deltaE: deltaE.get(orderId) ?? farmDeltaE }),
    namedOf: (filamentId) => namedOf.get(filamentId) ?? null,
    stock: farm.stockFeature === 'off' ? 'off' : 'on',
    lastBatchNumber: Object.fromEntries(orderRows.map((row) => [row.id, row.last_batch_number])),
  };
}

/**
 * The id of the lot of `key` (spec 2.8: one per part, filaments and holder). With `create` a missing
 * lot is made at 0; without, a missing lot is a bug in the rules, which only take from lots they see.
 */
async function lotOf(trx: Transaction<Database>, key: LotKey, create: boolean): Promise<string> {
  const filaments = JSON.stringify(lotFilaments(key.filaments));
  let query = trx
    .selectFrom('stock_lots')
    .select('id')
    .where('part_id', '=', key.partId)
    .where('filaments', '=', sql<unknown>`${filaments}::jsonb`);
  query =
    key.batchId === null
      ? query.where('batch_id', 'is', null)
      : query.where('batch_id', '=', key.batchId);
  const found = await query.executeTakeFirst();
  if (found !== undefined) return found.id;
  if (!create) throw new Error(`No stock lot of part ${key.partId} to take parts from`);
  const row = await trx
    .insertInto('stock_lots')
    .values({ part_id: key.partId, batch_id: key.batchId, count: 0, filaments })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Before a batch is deleted, its lots join the free lots of the same filaments with their movements:
 * otherwise deleting the batch would leave two free lots of one key.
 */
async function foldIntoFree(trx: Transaction<Database>, batchId: string): Promise<void> {
  const held = await trx
    .selectFrom('stock_lots')
    .select(['id', 'part_id', 'count', 'filaments'])
    .where('batch_id', '=', batchId)
    .execute();
  for (const lot of held) {
    const free = await lotOf(
      trx,
      {
        partId: lot.part_id,
        batchId: null,
        filaments: lot.filaments as Record<string, LotFilament>,
      },
      true,
    );
    await trx
      .updateTable('stock_movements')
      .set({ lot_id: free })
      .where('lot_id', '=', lot.id)
      .execute();
    await trx
      .updateTable('stock_lots')
      .set({ count: sql`count + ${lot.count}` })
      .where('id', '=', free)
      .execute();
    await trx.deleteFrom('stock_lots').where('id', '=', lot.id).execute();
  }
}

/** Writes changes in order, giving `pending:` ids real ones as it goes. */
async function applyToDatabase(
  trx: Transaction<Database>,
  changes: BookChange[],
  actor: BookActor,
  now: Date,
  touched: { orderIds: Set<string>; partIds: Set<string> },
): Promise<void> {
  const ids = new Map<string, string>();
  const real = (id: string | null) => (id === null ? null : (ids.get(id) ?? id));
  const orderOfBatch = async (batchId: string | null) => {
    if (batchId === null) return;
    const row = await trx
      .selectFrom('batches')
      .select('order_id')
      .where('id', '=', batchId)
      .executeTakeFirst();
    if (row !== undefined) touched.orderIds.add(row.order_id);
  };
  for (const change of changes) {
    switch (change.kind) {
      case 'move': {
        const batchId = real(change.batchId);
        for (const [key, delta] of [
          [change.from, -change.count],
          [change.to, change.count],
        ] as const) {
          if (key === null || delta === 0) continue;
          const lotId = await lotOf(trx, { ...key, batchId: real(key.batchId) }, delta > 0);
          const lot = await trx
            .updateTable('stock_lots')
            .set({ count: sql`count + ${delta}` })
            .where('id', '=', lotId)
            .returning(['part_id', 'batch_id'])
            .executeTakeFirstOrThrow();
          await trx
            .insertInto('stock_movements')
            .values({
              lot_id: lotId,
              delta,
              reason: change.reason,
              batch_id: batchId,
              run_id: actor.runId ?? null,
              user_id: actor.userId,
              note: actor.note ?? '',
              counted_from: change.counted?.from ?? null,
              counted_to: change.counted?.to ?? null,
              counted_scope: change.counted?.scope ?? null,
              created_at: now,
            })
            .execute();
          touched.partIds.add(lot.part_id);
          await orderOfBatch(lot.batch_id);
        }
        await orderOfBatch(batchId);
        break;
      }
      case 'batch_state': {
        const batchId = real(change.batchId) ?? change.batchId;
        await trx
          .updateTable('batches')
          .set({
            state: change.state,
            ...(change.state === 'complete' ? { completed_at: change.at } : {}),
            ...(change.state === 'closed' ? { closed_at: change.at, closed_by: actor.userId } : {}),
          })
          .where('id', '=', batchId)
          .execute();
        await orderOfBatch(batchId);
        break;
      }
      case 'open_batch': {
        const row = await trx
          .insertInto('batches')
          .values({
            order_id: change.batch.orderId,
            number: change.batch.number,
            quantity: change.batch.quantity,
            state: 'open',
            opened_at: change.at,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        ids.set(change.batch.id, row.id);
        await trx
          .updateTable('orders')
          .set({ last_batch_number: sql`greatest(last_batch_number, ${change.batch.number})` })
          .where('id', '=', change.batch.orderId)
          .execute();
        if (change.batch.parts.length > 0) {
          await trx
            .insertInto('batch_parts')
            .values(
              change.batch.parts.map((part) => ({
                batch_id: row.id,
                part_id: part.partId,
                required: part.required,
                margin: part.margin,
              })),
            )
            .execute();
        }
        touched.orderIds.add(change.batch.orderId);
        break;
      }
      case 'resize_batch': {
        const batchId = real(change.batchId) ?? change.batchId;
        await trx
          .updateTable('batches')
          .set({ quantity: change.quantity })
          .where('id', '=', batchId)
          .execute();
        await trx.deleteFrom('batch_parts').where('batch_id', '=', batchId).execute();
        if (change.parts.length > 0) {
          await trx
            .insertInto('batch_parts')
            .values(
              change.parts.map((p) => ({
                batch_id: batchId,
                part_id: p.partId,
                required: p.required,
                margin: p.margin,
              })),
            )
            .execute();
        }
        await orderOfBatch(batchId);
        break;
      }
      case 'delete_batch': {
        const batchId = real(change.batchId) ?? change.batchId;
        await orderOfBatch(batchId);
        await foldIntoFree(trx, batchId);
        await trx.deleteFrom('batches').where('id', '=', batchId).execute();
        break;
      }
      case 'order_state':
        await trx
          .updateTable('orders')
          .set({ state: change.state })
          .where('id', '=', change.orderId)
          .execute();
        touched.orderIds.add(change.orderId);
        break;
      case 'update_order': {
        const values: { quantity?: number; batch_size?: number } = {};
        if (change.quantity !== undefined) values.quantity = change.quantity;
        if (change.batchSize !== undefined) values.batch_size = change.batchSize;
        if (Object.keys(values).length > 0) {
          await trx.updateTable('orders').set(values).where('id', '=', change.orderId).execute();
        }
        if (change.parts !== undefined) await writeOrderParts(trx, change.orderId, change.parts);
        touched.orderIds.add(change.orderId);
        break;
      }
    }
  }
}

/** Replaces an order's part margins and colour rules. */
export async function writeOrderParts(
  trx: Transaction<Database>,
  orderId: string,
  parts: Array<{
    partId: string;
    margin: { kind: 'percent' | 'count'; value: number } | null;
    rules: Array<{
      roleId: string;
      materials: string[] | null;
      mode: 'any' | 'named' | 'hex' | 'filament';
      values: string[];
      mixing: boolean;
    }>;
  }>,
): Promise<void> {
  await trx.deleteFrom('order_colour_rules').where('order_id', '=', orderId).execute();
  await trx.deleteFrom('order_parts').where('order_id', '=', orderId).execute();
  if (parts.length > 0) {
    await trx
      .insertInto('order_parts')
      .values(
        parts.map((part) => ({
          order_id: orderId,
          part_id: part.partId,
          margin_kind: part.margin?.kind ?? null,
          margin_value: part.margin?.value ?? null,
        })),
      )
      .execute();
  }
  const rules = parts.flatMap((part) =>
    part.rules.map((rule) => ({ ...rule, partId: part.partId })),
  );
  if (rules.length > 0) {
    await trx
      .insertInto('order_colour_rules')
      .values(
        rules.map((rule) => ({
          order_id: orderId,
          part_id: rule.partId,
          role_id: rule.roleId,
          materials: rule.mode === 'filament' ? null : rule.materials,
          mode: rule.mode,
          values: rule.values,
          mixing: rule.mixing,
        })),
      )
      .execute();
  }
}
