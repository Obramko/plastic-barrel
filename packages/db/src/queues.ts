import {
  type PartsOrder,
  type Queue,
  QueueRuleError,
  type SchedulerQueue,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, QueuesTable } from './database.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** What a new queue is made of; it goes last and has no printers yet. */
export interface NewQueue {
  name: string;
  /** `balanced_kits` when left out. */
  partsOrder?: PartsOrder;
  customerId?: string | null;
}

/** What `update` can change; the priority changes through `reorder`, the printers through `setPrinters`. */
export interface QueueChanges {
  name?: string;
  partsOrder?: PartsOrder;
  customerId?: string | null;
}

function toQueue(row: Selectable<QueuesTable>, printerIds: string[]): Queue {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    partsOrder: row.parts_order,
    customerId: row.customer_id,
    printerIds,
  };
}

/** Queues that change priorities take this first, so two changes never interleave. */
async function lockQueues(trx: Transaction<Database>): Promise<void> {
  await sql`lock table queues in share row exclusive mode`.execute(trx);
}

async function readQueues(db: Db): Promise<Queue[]> {
  const rows = await db
    .selectFrom('queues')
    .selectAll()
    .orderBy('priority')
    .orderBy('name')
    .orderBy('id')
    .execute();
  const serving = await db
    .selectFrom('queue_printers')
    .innerJoin('printers', 'printers.id', 'queue_printers.printer_id')
    .select(['queue_printers.queue_id as queue_id', 'printers.id as printer_id'])
    .where('printers.archived_at', 'is', null)
    .orderBy('printers.name')
    .orderBy('printers.id')
    .execute();
  const byQueue = new Map<string, string[]>();
  for (const row of serving) {
    const ids = byQueue.get(row.queue_id) ?? [];
    ids.push(row.printer_id);
    byQueue.set(row.queue_id, ids);
  }
  return rows.map((row) => toQueue(row, byQueue.get(row.id) ?? []));
}

/** Queues and the printers that serve them (M2c spec 3.4). Priorities run 1 to n with no gaps. */
export class QueueRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every queue, the highest priority first. Archived printers are left out of `printerIds`. */
  async list(): Promise<Queue[]> {
    return readQueues(this.#db);
  }

  /** The queue with the highest priority. */
  async top(): Promise<Queue> {
    const first = (await readQueues(this.#db))[0];
    if (first === undefined) throw new QueueRuleError('not_found', 'There is no queue');
    return first;
  }

  /** Adds a queue after all others. */
  async create(input: NewQueue): Promise<Queue> {
    const id = await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        await lockQueues(trx);
        const last = await trx
          .selectFrom('queues')
          .select((eb) => eb.fn.max('priority').as('last'))
          .executeTakeFirst();
        const row = await trx
          .insertInto('queues')
          .values({
            name: input.name,
            priority: (last?.last ?? 0) + 1,
            parts_order: input.partsOrder ?? 'balanced_kits',
            customer_id: input.customerId ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return row.id;
      }),
    );
    return this.#get(id);
  }

  async update(id: string, changes: QueueChanges): Promise<Queue> {
    const set: Partial<Pick<QueuesTable, 'name' | 'customer_id'>> & {
      parts_order?: PartsOrder;
    } = {};
    if (changes.name !== undefined) set.name = changes.name;
    if (changes.partsOrder !== undefined) set.parts_order = changes.partsOrder;
    if (changes.customerId !== undefined) set.customer_id = changes.customerId;
    if (Object.keys(set).length > 0) {
      const done = await missingIsNotFound(() =>
        this.#db
          .updateTable('queues')
          .set(set)
          .where('id', '=', id)
          .returning('id')
          .executeTakeFirst(),
      );
      if (done === undefined) throw notFound();
    }
    return this.#get(id);
  }

  /**
   * Gives the queues the priorities 1 to n in the order of `ids`, which must name every queue once;
   * anything else is `order_mismatch`.
   */
  async reorder(ids: string[]): Promise<Queue[]> {
    await this.#db.transaction().execute(async (trx) => {
      await lockQueues(trx);
      const existing = await trx.selectFrom('queues').select('id').execute();
      const known = new Set(existing.map((row) => row.id));
      if (
        ids.length !== known.size ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => known.has(id))
      ) {
        throw new QueueRuleError('order_mismatch', 'The list must name every queue exactly once');
      }
      await renumber(trx, ids);
    });
    return readQueues(this.#db);
  }

  /**
   * Removes a queue after moving all its orders, finished ones too, to `moveOrdersTo`. The queue's
   * printers stop serving it, and the priorities close the gap. Answers the ids of the orders it moved.
   */
  async remove(id: string, moveOrdersTo: string): Promise<string[]> {
    return this.#db.transaction().execute(async (trx) => {
      await lockQueues(trx);
      const queues = await trx
        .selectFrom('queues')
        .select(['id', 'priority', 'name'])
        .orderBy('priority')
        .orderBy('name')
        .orderBy('id')
        .execute();
      if (!queues.some((queue) => queue.id === id)) throw notFound();
      if (queues.length === 1) {
        throw new QueueRuleError('last_queue', 'The last queue cannot be removed');
      }
      if (id === moveOrdersTo) {
        throw new QueueRuleError('same_queue', 'The orders must move to another queue');
      }
      if (!queues.some((queue) => queue.id === moveOrdersTo)) throw notFound();
      const moved = await trx
        .updateTable('orders')
        .set({ queue_id: moveOrdersTo })
        .where('queue_id', '=', id)
        .returning('id')
        .execute();
      await trx.deleteFrom('queues').where('id', '=', id).execute();
      await renumber(
        trx,
        queues.map((queue) => queue.id).filter((queueId) => queueId !== id),
      );
      return moved.map((order) => order.id);
    });
  }

  /** The ids of the queues a printer serves, an archived printer's included. */
  async servedBy(printerId: string): Promise<string[]> {
    const rows = await this.#db
      .selectFrom('queue_printers')
      .select('queue_id')
      .where('printer_id', '=', printerId)
      .orderBy('queue_id')
      .execute();
    return rows.map((row) => row.queue_id);
  }

  /** The queues a printer serves, replacing what it served before. */
  async setServing(printerId: string, queueIds: string[]): Promise<void> {
    const wanted = [...new Set(queueIds)];
    await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        const found =
          wanted.length === 0
            ? []
            : await trx.selectFrom('queues').select('id').where('id', 'in', wanted).execute();
        if (found.length !== wanted.length) throw notFound();
        await trx.deleteFrom('queue_printers').where('printer_id', '=', printerId).execute();
        if (wanted.length > 0) {
          await trx
            .insertInto('queue_printers')
            .values(wanted.map((queueId) => ({ queue_id: queueId, printer_id: printerId })))
            .execute();
        }
      }),
    );
  }

  /**
   * The printers that serve a queue, replacing what served it before. An archived printer that is
   * not in the list keeps its place (it serves the queue again when it returns).
   */
  async setPrinters(queueId: string, printerIds: string[]): Promise<void> {
    const wanted = [...new Set(printerIds)];
    await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        const queue = await trx
          .selectFrom('queues')
          .select('id')
          .where('id', '=', queueId)
          .executeTakeFirst();
        if (queue === undefined) throw notFound();
        let drop = trx
          .deleteFrom('queue_printers')
          .where('queue_id', '=', queueId)
          .where('printer_id', 'in', (eb) =>
            eb.selectFrom('printers').select('id').where('archived_at', 'is', null),
          );
        if (wanted.length > 0) drop = drop.where('printer_id', 'not in', wanted);
        await drop.execute();
        if (wanted.length > 0) {
          await trx
            .insertInto('queue_printers')
            .values(wanted.map((printerId) => ({ queue_id: queueId, printer_id: printerId })))
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
      }),
    );
  }

  /** The queues as the scheduler sees them: archived printers are left out. */
  async schedulerQueues(): Promise<SchedulerQueue[]> {
    return (await readQueues(this.#db)).map((queue) => ({
      id: queue.id,
      name: queue.name,
      priority: queue.priority,
      partsOrder: queue.partsOrder,
      printerIds: queue.printerIds,
    }));
  }

  async #get(id: string): Promise<Queue> {
    const queue = (await readQueues(this.#db)).find((candidate) => candidate.id === id);
    if (queue === undefined) throw notFound();
    return queue;
  }
}

function notFound(): QueueRuleError {
  return new QueueRuleError('not_found', 'No such queue');
}

/**
 * Runs `work`, turning a foreign key violation (a printer, queue or customer that does not exist,
 * or a queue removed while the change ran) into `not_found`.
 */
async function missingIsNotFound<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === '23503') {
      throw new QueueRuleError('not_found', 'A queue, printer or customer does not exist');
    }
    throw error;
  }
}

async function renumber(trx: Transaction<Database>, ids: string[]): Promise<void> {
  for (const [index, queueId] of ids.entries()) {
    await trx
      .updateTable('queues')
      .set({ priority: index + 1 })
      .where('id', '=', queueId)
      .execute();
  }
}
