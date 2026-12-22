import type { QueuePreset } from '@plastic-barrel/core';
import { type RawBuilder, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import type { Database } from './database.ts';
import { readRows } from './queues.ts';

/** Where a colour rule names a colour or an effect: an order, or the queue of a row outside orders. */
export interface RuleUsage {
  order: { id: string; name: string } | null;
  queue: { id: string; name: string | null; preset: QueuePreset | null } | null;
}

/** A colour or an effect that work still needs cannot be deleted; `usage` says where the first one is. */
export class NamedByRuleError extends CatalogRuleError {
  readonly usage: RuleUsage;

  constructor(name: string, usage: RuleUsage) {
    const { order, queue } = usage;
    super(
      'in_use',
      order !== null
        ? `The order ${order.name} names ${name}`
        : `A row of the queue ${queue?.name ?? queue?.preset ?? ''} names ${name}`,
    );
    this.usage = usage;
  }
}

/** The states of an order that still makes parts or may go on with them. */
const IN_WORK = ['active', 'paused'] as const;

/** Whether a rule of `table` names the colour or the effect. */
function names(
  what: 'colour' | 'effect',
  id: string,
  table: 'order_colour_rules' | 'queue_row_colour_rules',
): RawBuilder<boolean> {
  const column = (name: string) => sql.ref(`${table}.${name}`);
  return what === 'effect'
    ? sql<boolean>`${id} = any(${column('effects')})`
    : sql<boolean>`(${column('mode')} = 'named' and ${id} = any(${column('values')}))`;
}

/**
 * Refuses with `NamedByRuleError` a colour or an effect that work still needs: the rules of an
 * active or paused order, or of a queue row that has parts to make. Finished and cancelled orders and
 * rows that made their parts keep nothing.
 */
export async function notNamedOrThrow(
  trx: Transaction<Database>,
  what: 'colour' | 'effect',
  { id, name }: { id: string; name: string },
): Promise<void> {
  const order = await trx
    .selectFrom('orders')
    .innerJoin('order_colour_rules', 'order_colour_rules.order_id', 'orders.id')
    .select(['orders.id', 'orders.name'])
    .where('orders.state', 'in', IN_WORK)
    .where(names(what, id, 'order_colour_rules'))
    .orderBy('orders.created_at')
    .executeTakeFirst();
  if (order !== undefined) throw new NamedByRuleError(name, { order, queue: null });

  const naming = await trx
    .selectFrom('queue_rows')
    .innerJoin('queue_row_colour_rules', 'queue_row_colour_rules.row_id', 'queue_rows.id')
    .leftJoin('orders', 'orders.id', 'queue_rows.order_id')
    .selectAll('queue_rows')
    .distinct()
    .where((eb) => eb.or([eb('orders.id', 'is', null), eb('orders.state', 'in', IN_WORK)]))
    .where(names(what, id, 'queue_row_colour_rules'))
    .execute();
  const row = (await readRows(trx, naming)).find((one) => !one.done);
  if (row === undefined) return;
  if (row.orderId !== null) {
    const own = await trx
      .selectFrom('orders')
      .select(['id', 'name'])
      .where('id', '=', row.orderId)
      .executeTakeFirstOrThrow();
    throw new NamedByRuleError(name, { order: own, queue: null });
  }
  const queue = await trx
    .selectFrom('queues')
    .select(['id', 'name', 'preset'])
    .where('id', '=', row.queueId)
    .executeTakeFirstOrThrow();
  throw new NamedByRuleError(name, { order: null, queue });
}
