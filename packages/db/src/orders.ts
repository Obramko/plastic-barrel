import {
  type Batch,
  BookRuleError,
  cancelOrder,
  changeOrder,
  closeBatch,
  type Order,
  type OrderPart,
  type OrderState,
  type OrderTarget,
  type Queue,
  releaseRefused,
} from '@plastic-barrel/core';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { Database, OrdersTable } from './database.ts';
import {
  type BookActor,
  type OrderBookStore,
  type Touched,
  writeOrderParts,
} from './order-book-store.ts';
import { writeOverrides } from './settings.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** An order with its batches, oldest first. */
export interface OrderWithBatches extends Order {
  batches: Batch[];
}

/** Reads the orders with the given ids: their parts, rules and batches. */
export async function readOrders(
  db: Db,
  rows: Selectable<OrdersTable>[],
): Promise<OrderWithBatches[]> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const [parts, rules, batches, batchParts] = await Promise.all([
    db.selectFrom('order_parts').selectAll().where('order_id', 'in', ids).execute(),
    db
      .selectFrom('order_colour_rules')
      .innerJoin('part_roles', 'part_roles.id', 'order_colour_rules.role_id')
      .selectAll('order_colour_rules')
      .where('order_colour_rules.order_id', 'in', ids)
      .orderBy('part_roles.position')
      .execute(),
    db.selectFrom('batches').selectAll().where('order_id', 'in', ids).orderBy('number').execute(),
    db
      .selectFrom('batch_parts')
      .innerJoin('batches', 'batches.id', 'batch_parts.batch_id')
      .selectAll('batch_parts')
      .where('batches.order_id', 'in', ids)
      .orderBy('batch_parts.part_id')
      .execute(),
  ]);
  return rows.map((row) => {
    const partIds = [
      ...new Set([
        ...parts.filter((p) => p.order_id === row.id).map((p) => p.part_id),
        ...rules.filter((r) => r.order_id === row.id).map((r) => r.part_id),
      ]),
    ].sort();
    const orderParts: OrderPart[] = partIds.map((partId) => {
      const own = parts.find((p) => p.order_id === row.id && p.part_id === partId);
      return {
        partId,
        margin:
          own === undefined || own.margin_kind === null || own.margin_value === null
            ? null
            : { kind: own.margin_kind, value: own.margin_value },
        rules: rules
          .filter((r) => r.order_id === row.id && r.part_id === partId)
          .map((r) => ({
            roleId: r.role_id,
            materials: r.materials,
            mode: r.mode,
            values: r.values,
            mixing: r.mixing,
          })),
      };
    });
    return {
      id: row.id,
      name: row.name,
      queueId: row.queue_id,
      priority: row.priority,
      deadline: row.deadline,
      customerId: row.customer_id,
      target:
        row.product_id !== null
          ? { kind: 'product', productId: row.product_id, kits: row.quantity }
          : { kind: 'part', partId: row.part_id ?? '', count: row.quantity },
      batchSize: row.batch_size,
      state: row.state,
      parts: orderParts,
      createdAt: row.created_at,
      batches: batches
        .filter((batch) => batch.order_id === row.id)
        .map((batch) => ({
          id: batch.id,
          orderId: batch.order_id,
          number: batch.number,
          quantity: batch.quantity,
          state: batch.state,
          parts: batchParts
            .filter((part) => part.batch_id === batch.id)
            .map((part) => ({
              partId: part.part_id,
              required: part.required,
              margin: part.margin,
            })),
        })),
    };
  });
}

/** A new order (spec 2.6). Without `customerId` it takes its product's customer (2.3). */
export interface NewOrder {
  name: string;
  /** The queue; "Main" when left out. */
  queueId?: string;
  priority: number;
  deadline: Date | null;
  customerId?: string | null;
  target: OrderTarget;
  batchSize: number;
  parts: OrderPart[];
}

/** What an order change sets; fields left out stay (spec 3.6). */
export type OrderChanges = Partial<{
  name: string;
  priority: number;
  deadline: Date | null;
  queueId: string;
  customerId: string | null;
  quantity: number;
  batchSize: number;
  parts: OrderPart[];
}>;

/** Orders, their batches and the queues (M2a spec 2.6, 2.7). Writes go through the order book. */
export class OrderRepository {
  readonly #db: Kysely<Database>;
  readonly #store: OrderBookStore;

  constructor(db: Kysely<Database>, store: OrderBookStore) {
    this.#db = db;
    this.#store = store;
  }

  /**
   * Creates an order and opens its first batch, taking free stock that matches (spec 3.2, 3.3).
   * An archived product or part is refused (`archived`), and so is a rule for a colour the part
   * does not have or with an empty materials list (`invalid_rule`).
   */
  async create(
    input: NewOrder,
    actor: BookActor,
  ): Promise<{ order: OrderWithBatches; touched: Touched }> {
    const { result, touched } = await this.#store.transaction(async (_book, _apply, trx) => {
      const queueId =
        input.queueId ??
        (
          await trx
            .selectFrom('queues')
            .select('id')
            .orderBy('priority')
            .orderBy('name')
            .executeTakeFirstOrThrow()
        ).id;
      let customerId = input.customerId ?? null;
      let partIds: string[];
      if (input.target.kind === 'product') {
        const product = await trx
          .selectFrom('products')
          .select(['archived_at', 'customer_id'])
          .where('id', '=', input.target.productId)
          .executeTakeFirst();
        if (product === undefined) throw new BookRuleError('not_found', 'No such product');
        if (product.archived_at !== null)
          throw new BookRuleError('archived', 'The product is archived');
        if (input.customerId === undefined) customerId = product.customer_id;
        partIds = (
          await trx
            .selectFrom('bom_lines')
            .select('part_id')
            .where('product_id', '=', input.target.productId)
            .execute()
        ).map((line) => line.part_id);
      } else {
        partIds = [input.target.partId];
      }
      await checkParts(trx, partIds, input.parts, true);
      const row = await trx
        .insertInto('orders')
        .values({
          name: input.name,
          queue_id: queueId,
          priority: input.priority,
          deadline: input.deadline,
          customer_id: customerId,
          product_id: input.target.kind === 'product' ? input.target.productId : null,
          part_id: input.target.kind === 'part' ? input.target.partId : null,
          quantity: input.target.kind === 'product' ? input.target.kits : input.target.count,
          batch_size: input.batchSize,
          state: 'active',
          created_at: this.#store.clock.now(),
          created_by: actor.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeOrderParts(trx, row.id, input.parts);
      return row.id;
    }, actor);
    const order = await this.get(result);
    if (order === null) throw new Error('The new order is missing');
    return {
      order,
      touched: { ...touched, orderIds: [...new Set([...touched.orderIds, result])] },
    };
  }

  /** Changes an order (spec 3.6). */
  /**
   * Sets the order's own setting values (null clears one) in the book's transaction, and releases
   * the held lots the new values refuse, such as a tighter `colourMatchDeltaE` (spec 3.6).
   */
  async setSettings(
    id: string,
    changes: { colourMatchDeltaE?: number | null },
    actor: BookActor,
  ): Promise<Touched> {
    const { touched } = await this.#store.transaction(async (before, apply, trx) => {
      if (!before.orders.some((candidate) => candidate.id === id)) {
        throw new BookRuleError('not_found', 'No such order');
      }
      await writeOverrides(trx, 'order', id, changes, this.#store.clock.now());
      const after = await apply([]);
      await apply(releaseRefused(before, after, id));
    }, actor);
    return { ...touched, orderIds: [...new Set([...touched.orderIds, id])] };
  }

  async update(id: string, changes: OrderChanges, actor: BookActor): Promise<Touched> {
    const { touched } = await this.#store.transaction(async (book, apply, trx) => {
      const order = book.orders.find((candidate) => candidate.id === id);
      if (order === undefined) throw new BookRuleError('not_found', 'No such order');
      const plain: Record<string, unknown> = {};
      if (changes.name !== undefined) plain.name = changes.name;
      if (changes.priority !== undefined) plain.priority = changes.priority;
      if (changes.deadline !== undefined) plain.deadline = changes.deadline;
      if (changes.queueId !== undefined) plain.queue_id = changes.queueId;
      if (changes.customerId !== undefined) plain.customer_id = changes.customerId;
      if (Object.keys(plain).length > 0) {
        await trx.updateTable('orders').set(plain).where('id', '=', id).execute();
      }
      if (changes.parts !== undefined) {
        const partIds =
          order.target.kind === 'product'
            ? (book.bom[order.target.productId] ?? []).map((line) => line.partId)
            : [order.target.partId];
        await checkParts(trx, partIds, changes.parts, false);
      }
      const book2 = await apply([]);
      const structural = {
        ...(changes.quantity === undefined ? {} : { quantity: changes.quantity }),
        ...(changes.batchSize === undefined ? {} : { batchSize: changes.batchSize }),
        ...(changes.parts === undefined ? {} : { parts: changes.parts }),
      };
      if (Object.keys(structural).length > 0) await apply(changeOrder(book2, id, structural));
    }, actor);
    return { ...touched, orderIds: [...new Set([...touched.orderIds, id])] };
  }

  /** Pauses an active order or resumes a paused one (spec 2.6). */
  async setPaused(id: string, paused: boolean, actor: BookActor): Promise<Touched> {
    const { touched } = await this.#store.transaction(async (book, apply) => {
      const order = book.orders.find((candidate) => candidate.id === id);
      if (order === undefined) throw new BookRuleError('not_found', 'No such order');
      const from = paused ? 'active' : 'paused';
      if (order.state !== from)
        throw new BookRuleError('not_active', `The order is ${order.state}`);
      await apply([{ kind: 'order_state', orderId: id, state: paused ? 'paused' : 'active' }]);
    }, actor);
    return touched;
  }

  /** Cancels an order (spec 3.6). */
  async cancel(id: string, actor: BookActor): Promise<Touched> {
    const { touched } = await this.#store.transaction(async (book, apply) => {
      const order = book.orders.find((candidate) => candidate.id === id);
      if (order === undefined) throw new BookRuleError('not_found', 'No such order');
      if (order.state === 'cancelled' || order.state === 'done') {
        throw new BookRuleError('not_active', `The order is ${order.state}`);
      }
      await apply(cancelOrder(book, id));
    }, actor);
    return touched;
  }

  /** Closes a batch with the extras choice per part (spec 3.5). */
  async closeBatch(
    batchId: string,
    extras: Record<string, 'box' | 'stock'>,
    actor: BookActor,
  ): Promise<Touched> {
    const { touched } = await this.#store.transaction(async (book, apply) => {
      await apply(closeBatch(book, batchId, extras, this.#store.clock.now()));
    }, actor);
    return touched;
  }

  /** Orders, oldest first, narrowed to one state when given. */
  async list(options: { state?: OrderState } = {}): Promise<OrderWithBatches[]> {
    let query = this.#db.selectFrom('orders').selectAll();
    if (options.state !== undefined) query = query.where('state', '=', options.state);
    return readOrders(this.#db, await query.orderBy('created_at').orderBy('id').execute());
  }

  async get(id: string): Promise<OrderWithBatches | null> {
    const row = await this.#db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    return (await readOrders(this.#db, [row]))[0] ?? null;
  }

  /** Every queue, the highest priority first. */
  async queues(): Promise<Queue[]> {
    return this.#db
      .selectFrom('queues')
      .select(['id', 'name', 'priority'])
      .orderBy('priority')
      .orderBy('name')
      .execute();
  }
}

/**
 * Checks the parts and rules of an order: every part is the target's, not archived when the order
 * is new, and every rule names a colour of its part with materials that are null or not empty.
 */
async function checkParts(
  trx: Transaction<Database>,
  targetParts: string[],
  parts: OrderPart[],
  fresh: boolean,
): Promise<void> {
  if (fresh && targetParts.length > 0) {
    const archived = await trx
      .selectFrom('parts')
      .select('name')
      .where('id', 'in', targetParts)
      .where('archived_at', 'is not', null)
      .executeTakeFirst();
    if (archived !== undefined) throw new BookRuleError('archived', `${archived.name} is archived`);
  }
  for (const part of parts) {
    if (!targetParts.includes(part.partId)) {
      throw new BookRuleError('invalid_rule', 'A rule names a part the order does not make');
    }
    if (part.rules.length === 0) continue;
    const roles = await trx
      .selectFrom('part_roles')
      .select('id')
      .where('part_id', '=', part.partId)
      .execute();
    const known = new Set(roles.map((role) => role.id));
    for (const rule of part.rules) {
      if (!known.has(rule.roleId)) {
        throw new BookRuleError('invalid_rule', 'A rule names a colour the part does not have');
      }
      if (rule.mode !== 'filament' && rule.materials !== null && rule.materials.length === 0) {
        throw new BookRuleError(
          'invalid_rule',
          'A rule needs one or more materials, or any material',
        );
      }
    }
  }
}
