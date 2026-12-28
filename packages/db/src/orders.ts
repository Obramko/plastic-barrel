import {
  type BomLine,
  type Clock,
  type ColourRule,
  type ColourWorld,
  type DateProgress,
  type DatesProblem,
  dateProgress,
  datesProblem,
  type EarlierDate,
  type Order,
  type OrderNeed,
  type OrderPart,
  type OrderState,
  type OrderTarget,
  orderComplete,
  orderNeeds,
  orderQuantity,
  runCounts,
} from '@plastic-barrel/core';
import type { Kysely, Selectable, Transaction } from 'kysely';
import {
  MISSING_NAMES,
  missingName,
  type RuleInput,
  readEffectMarks,
  ruleColumns,
  ruleOf,
  settledRules,
} from './colour-rule-rows.ts';
import type { Database, OrdersTable } from './database.ts';
import { type KeyedRun, runPartCounts } from './run-counts.ts';
import { writeOverrides } from './settings.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** Why an order change was refused. */
export type OrderRuleCode =
  | 'not_found'
  | 'not_active'
  | 'archived'
  | 'invalid_rule'
  | 'unknown_effect'
  | 'unknown_colour'
  | DatesProblem;

/** An order change the rules refuse (M2a spec 2.6). */
export class OrderRuleError extends Error {
  readonly code: OrderRuleCode;

  constructor(code: OrderRuleCode, message: string) {
    super(message);
    this.name = 'OrderRuleError';
    this.code = code;
  }
}

/** An order with what it needs of each part and how much is made (scheduler rethink spec 9.2). */
export interface OrderWithNeeds extends Order {
  needs: OrderNeed[];
  /** How each of its dates is doing, in time order (order dates spec). */
  dates: DateProgress[];
}

/** The BOM lines of the given products, by product id. */
async function bomOf(db: Db, productIds: string[]): Promise<Record<string, BomLine[]>> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return {};
  const lines = await db
    .selectFrom('bom_lines')
    .selectAll()
    .where('product_id', 'in', ids)
    .orderBy('part_id')
    .execute();
  return Object.fromEntries(
    ids.map((id) => [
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
  );
}

const bomFor = (bom: Record<string, BomLine[]>, order: Pick<Order, 'target'>) =>
  order.target.kind === 'product' ? (bom[order.target.productId] ?? []) : [];

/**
 * An order's made parts: the frozen count with corrections plus what its complete runs made, never
 * below 0; and what its runs print now (scheduler rethink spec 9.2).
 */
function madeOf(
  frozen: Array<{ part_id: string; count: number }>,
  runs: KeyedRun[],
): { made: Record<string, number>; printing: Record<string, number> } {
  const counted = runCounts(runs);
  const made: Record<string, number> = { ...counted.made };
  for (const entry of frozen) made[entry.part_id] = (made[entry.part_id] ?? 0) + entry.count;
  for (const [partId, count] of Object.entries(made)) {
    if (count <= 0) delete made[partId];
  }
  return { made, printing: counted.printing };
}

/** Reads the given order rows with their parts, rules, made counts and needs. */
export async function readOrders(
  db: Db,
  rows: Selectable<OrdersTable>[],
): Promise<OrderWithNeeds[]> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const [dates, parts, rules, frozen, runs, bom] = await Promise.all([
    db
      .selectFrom('order_dates')
      .selectAll()
      .where('order_id', 'in', ids)
      .orderBy('deadline')
      .execute(),
    db.selectFrom('order_parts').selectAll().where('order_id', 'in', ids).execute(),
    db
      .selectFrom('order_colour_rules')
      .innerJoin('part_roles', 'part_roles.id', 'order_colour_rules.role_id')
      .selectAll('order_colour_rules')
      .where('order_colour_rules.order_id', 'in', ids)
      .orderBy('part_roles.position')
      .execute(),
    db.selectFrom('order_made_parts').selectAll().where('order_id', 'in', ids).execute(),
    runPartCounts(db, { orderIds: ids }),
    bomOf(
      db,
      rows.flatMap((row) => (row.product_id === null ? [] : [row.product_id])),
    ),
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
        rules: rules.filter((r) => r.order_id === row.id && r.part_id === partId).map(ruleOf),
      };
    });
    const order: Order = {
      id: row.id,
      name: row.name,
      deadline: row.deadline,
      earlier: dates
        .filter((date) => date.order_id === row.id)
        .map(({ deadline, quantity }) => ({ deadline, quantity })),
      customerId: row.customer_id,
      target:
        row.product_id !== null
          ? { kind: 'product', productId: row.product_id, kits: row.quantity }
          : { kind: 'part', partId: row.part_id ?? '', count: row.quantity },
      state: row.state,
      pausedAt: row.paused_at,
      parts: orderParts,
      made: madeOf(
        frozen.filter((entry) => entry.order_id === row.id),
        runs.filter((run) => run.key === row.id),
      ).made,
      printing: madeOf(
        [],
        runs.filter((run) => run.key === row.id),
      ).printing,
      createdAt: row.created_at,
    };
    const needs = orderNeeds(order, bomFor(bom, order));
    return { ...order, needs, dates: dateProgress(order, needs) };
  });
}

/** A print that runs now for an order: the parts it makes for it, on which printer. */
export interface OrderPrint {
  orderId: string;
  /** Null when the printer is gone. */
  printerId: string | null;
  partIds: string[];
}

/** Every order with the BOM lines and the colour world the scheduler's catalog input reads. */
export interface OrderShelf {
  orders: Order[];
  bom: Record<string, BomLine[]>;
  world: (orderId: string) => Omit<ColourWorld, 'filaments'>;
  /** The named colour of a filament, or null. */
  namedOf: (filamentId: string) => string | null;
}

/** Reads every order, oldest first, with the BOM lines of their products and their colour worlds. */
export async function loadOrders(db: Db): Promise<OrderShelf> {
  const rows = await db.selectFrom('orders').selectAll().orderBy('created_at').execute();
  const orders = await readOrders(db, rows);
  const bom = await bomOf(
    db,
    orders.flatMap((order) => (order.target.kind === 'product' ? [order.target.productId] : [])),
  );
  const named = await db.selectFrom('colour_filaments').selectAll().execute();
  const namedFilaments = new Map<string, string[]>();
  for (const row of named) {
    namedFilaments.set(row.named_colour_id, [
      ...(namedFilaments.get(row.named_colour_id) ?? []),
      row.filament_id,
    ]);
  }
  const namedOf = new Map(named.map((row) => [row.filament_id, row.named_colour_id]));
  const farm = await db
    .selectFrom('farm_settings')
    .select('value')
    .where('key', '=', 'colourMatchDeltaE')
    .executeTakeFirst();
  const orderDeltaE = await db
    .selectFrom('setting_values')
    .select(['target_id', 'value'])
    .where('level', '=', 'order')
    .where('key', '=', 'colourMatchDeltaE')
    .execute();
  const effects = await readEffectMarks(db);
  const deltaE = new Map(orderDeltaE.map((row) => [row.target_id, Number(row.value)]));
  // jsonb arrives parsed.
  const farmDeltaE = typeof farm?.value === 'number' ? farm.value : 5;
  return {
    orders: orders.map(({ needs: _needs, dates: _dates, ...order }) => order),
    bom,
    world: (orderId) => ({
      namedFilaments,
      deltaE: deltaE.get(orderId) ?? farmDeltaE,
      effects,
    }),
    namedOf: (filamentId) => namedOf.get(filamentId) ?? null,
  };
}

/** An order's part with its rules as they are sent. */
export type OrderPartInput = Omit<OrderPart, 'rules'> & { rules: RuleInput[] };

function settledParts(parts: readonly OrderPartInput[], stored: readonly OrderPart[]): OrderPart[] {
  return parts.map((part) => ({
    ...part,
    rules: settledRules(part.rules, stored.find((one) => one.partId === part.partId)?.rules ?? []),
  }));
}

/** A new order (spec 2.6). Without `customerId` it takes its product's customer (2.3). */
export interface NewOrder {
  name: string;
  deadline: Date | null;
  /** The dates before the last one, in any order; none when left out. */
  earlier?: readonly EarlierDate[];
  customerId?: string | null;
  target: OrderTarget;
  parts: OrderPartInput[];
}

/** What an order change sets; fields left out stay (spec 3.6). */
export type OrderChanges = Partial<{
  name: string;
  deadline: Date | null;
  /** Replaces the dates before the last one. */
  earlier: readonly EarlierDate[];
  customerId: string | null;
  quantity: number;
  parts: OrderPartInput[];
  /** Good parts made, by part id; a part left out keeps its count, 0 clears it. */
  made: Record<string, number>;
}>;

/** Orders (M2a spec 2.6, scheduler rethink spec 9). */
export class OrderRepository {
  readonly #db: Kysely<Database>;
  readonly #clock: Clock;

  constructor(db: Kysely<Database>, clock: Clock) {
    this.#db = db;
    this.#clock = clock;
  }

  /**
   * Creates an active order. An archived product or part is refused (`archived`), and so is a rule
   * for a colour the part does not have or with an empty materials list (`invalid_rule`). Dates
   * that do not hold together are refused by the rule they break.
   */
  async create(input: NewOrder, by: string | null): Promise<OrderWithNeeds> {
    const id = await this.#db.transaction().execute(async (trx) => {
      let customerId = input.customerId ?? null;
      let partIds: string[];
      if (input.target.kind === 'product') {
        const product = await trx
          .selectFrom('products')
          .select(['archived_at', 'customer_id'])
          .where('id', '=', input.target.productId)
          .executeTakeFirst();
        if (product === undefined) throw new OrderRuleError('not_found', 'No such product');
        if (product.archived_at !== null)
          throw new OrderRuleError('archived', 'The product is archived');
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
      const parts = settledParts(input.parts, []);
      await checkParts(trx, partIds, parts, null);
      const quantity = orderQuantity(input);
      const earlier = input.earlier ?? [];
      checkDates({ quantity, deadline: input.deadline, earlier });
      const row = await trx
        .insertInto('orders')
        .values({
          name: input.name,
          deadline: input.deadline,
          customer_id: customerId,
          product_id: input.target.kind === 'product' ? input.target.productId : null,
          part_id: input.target.kind === 'part' ? input.target.partId : null,
          quantity,
          state: 'active',
          created_at: this.#clock.now(),
          created_by: by,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writeOrderParts(trx, row.id, parts);
      await writeOrderDates(trx, row.id, earlier);
      return row.id;
    });
    return this.#getOrThrow(id);
  }

  /**
   * Changes an order (spec 3.6). An active order whose parts are all made becomes done, and a done
   * one that needs more again becomes active (scheduler rethink spec 9.2).
   */
  async update(id: string, changes: OrderChanges): Promise<OrderWithNeeds> {
    await this.#db.transaction().execute(async (trx) => {
      const order = await this.#locked(trx, id);
      checkDates({
        quantity: changes.quantity ?? orderQuantity(order),
        deadline: changes.deadline === undefined ? order.deadline : changes.deadline,
        earlier: changes.earlier ?? order.earlier ?? [],
      });
      const plain: Record<string, unknown> = {};
      if (changes.name !== undefined) plain.name = changes.name;
      if (changes.deadline !== undefined) plain.deadline = changes.deadline;
      if (changes.customerId !== undefined) plain.customer_id = changes.customerId;
      if (changes.quantity !== undefined) plain.quantity = changes.quantity;
      if (Object.keys(plain).length > 0) {
        await trx.updateTable('orders').set(plain).where('id', '=', id).execute();
      }
      if (changes.earlier !== undefined) await writeOrderDates(trx, id, changes.earlier);
      const partIds = order.needs.map((need) => need.partId);
      if (changes.parts !== undefined) {
        const parts = settledParts(changes.parts, order.parts);
        await checkParts(trx, partIds, parts, order.parts);
        await writeOrderParts(trx, id, parts);
        await followOrderRules(trx, id, order.parts, parts);
      }
      if (changes.made !== undefined) {
        for (const [partId, count] of Object.entries(changes.made)) {
          if (!partIds.includes(partId)) {
            throw new OrderRuleError(
              'invalid_rule',
              'A count names a part the order does not make',
            );
          }
          // The count is the whole made; what runs made stays theirs, the rest is adjusted here.
          const fromRuns =
            runCounts(
              (await runPartCounts(trx, { orderIds: [id] })).filter((run) => run.key === id),
            ).made[partId] ?? 0;
          await trx
            .deleteFrom('order_made_parts')
            .where('order_id', '=', id)
            .where('part_id', '=', partId)
            .execute();
          if (count - fromRuns !== 0) {
            await trx
              .insertInto('order_made_parts')
              .values({ order_id: id, part_id: partId, count: count - fromRuns })
              .execute();
          }
        }
      }
      await settleState(trx, id);
    });
    return this.#getOrThrow(id);
  }

  /**
   * Sets the order's own setting values (null clears one), such as `colourMatchDeltaE`. A missing
   * order is `not_found`.
   */
  async setSettings(id: string, changes: { colourMatchDeltaE?: number | null }): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      await this.#locked(trx, id);
      await writeOverrides(trx, 'order', id, changes, this.#clock.now());
    });
  }

  /** Pauses an active order or resumes a paused one (spec 2.6); any other is `not_active`. */
  async setPaused(id: string, paused: boolean): Promise<OrderWithNeeds> {
    await this.#db.transaction().execute(async (trx) => {
      const order = await this.#locked(trx, id);
      const from = paused ? 'active' : 'paused';
      if (order.state !== from)
        throw new OrderRuleError('not_active', `The order is ${order.state}`);
      await trx
        .updateTable('orders')
        .set({
          state: paused ? 'paused' : 'active',
          paused_at: paused ? this.#clock.now() : null,
        })
        .where('id', '=', id)
        .execute();
      if (!paused) await settleState(trx, id);
    });
    return this.#getOrThrow(id);
  }

  /** Cancels an order that is active or paused (spec 3.6); a done or cancelled one is `not_active`. */
  async cancel(id: string): Promise<OrderWithNeeds> {
    await this.#db.transaction().execute(async (trx) => {
      const order = await this.#locked(trx, id);
      if (order.state === 'cancelled' || order.state === 'done') {
        throw new OrderRuleError('not_active', `The order is ${order.state}`);
      }
      await trx
        .updateTable('orders')
        .set({ state: 'cancelled', paused_at: null })
        .where('id', '=', id)
        .execute();
    });
    return this.#getOrThrow(id);
  }

  /**
   * Settles the state of each order after its runs moved (scheduler rethink spec 9.2): done when
   * every part is made, active again when a reject took a part back. Returns the ids that changed.
   */
  async settleFor(ids: string[]): Promise<string[]> {
    const changed: string[] = [];
    for (const id of [...new Set(ids)].sort()) {
      const moved = await this.#db.transaction().execute(async (trx) => {
        const locked = await trx
          .selectFrom('orders')
          .select('id')
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        return locked === undefined ? false : settleState(trx, id);
      });
      if (moved) changed.push(id);
    }
    return changed;
  }

  /** Every order with the BOM lines and colour worlds that judge them; see `loadOrders`. */
  shelf(): Promise<OrderShelf> {
    return loadOrders(this.#db);
  }

  /** Orders, oldest first, narrowed to one state when given. */
  async list(options: { state?: OrderState } = {}): Promise<OrderWithNeeds[]> {
    let query = this.#db.selectFrom('orders').selectAll();
    if (options.state !== undefined) query = query.where('state', '=', options.state);
    return readOrders(this.#db, await query.orderBy('created_at').orderBy('id').execute());
  }

  async get(id: string): Promise<OrderWithNeeds | null> {
    const row = await this.#db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return null;
    return (await readOrders(this.#db, [row]))[0] ?? null;
  }

  /** The prints that run now for these orders, the ones their `printing` counts. */
  async prints(ids: readonly string[]): Promise<OrderPrint[]> {
    const running = (await runPartCounts(this.#db, { orderIds: [...ids] })).flatMap((run) => {
      const partIds = Object.keys(runCounts([run]).printing);
      return partIds.length === 0 ? [] : [{ orderId: run.key, runId: run.runId, partIds }];
    });
    if (running.length === 0) return [];
    const runs = await this.#db
      .selectFrom('print_runs')
      .select(['id', 'printer_id'])
      .where(
        'id',
        'in',
        running.map((run) => run.runId),
      )
      .execute();
    const printerOf = new Map(runs.map((run) => [run.id, run.printer_id]));
    return running.map(({ runId, ...print }) => ({
      ...print,
      printerId: printerOf.get(runId) ?? null,
    }));
  }

  /** The orders among `ids`, in no order; one that is gone has no entry. */
  async some(ids: readonly string[]): Promise<OrderWithNeeds[]> {
    if (ids.length === 0) return [];
    const rows = await this.#db.selectFrom('orders').selectAll().where('id', 'in', ids).execute();
    return readOrders(this.#db, rows);
  }

  async #getOrThrow(id: string): Promise<OrderWithNeeds> {
    const order = await this.get(id);
    if (order === null) throw new OrderRuleError('not_found', 'No such order');
    return order;
  }

  /** The order, its row locked for the transaction; `not_found` when there is none. */
  async #locked(trx: Transaction<Database>, id: string): Promise<OrderWithNeeds> {
    const row = await trx
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) throw new OrderRuleError('not_found', 'No such order');
    const order = (await readOrders(trx, [row]))[0];
    if (order === undefined) throw new OrderRuleError('not_found', 'No such order');
    return order;
  }
}

/**
 * Marks an active order done when every part is made, and a done one active when it is not. True
 * when the state changed.
 */
export async function settleState(trx: Transaction<Database>, id: string): Promise<boolean> {
  const row = await trx.selectFrom('orders').selectAll().where('id', '=', id).executeTakeFirst();
  const order = row === undefined ? undefined : (await readOrders(trx, [row]))[0];
  if (order === undefined || (order.state !== 'active' && order.state !== 'done')) return false;
  const bom = await bomOf(trx, order.target.kind === 'product' ? [order.target.productId] : []);
  const complete = orderComplete(order, bomFor(bom, order));
  const state = complete ? 'done' : 'active';
  if (state === order.state) return false;
  await trx.updateTable('orders').set({ state }).where('id', '=', id).execute();
  return true;
}

/** A part's colour rules in a form two lists compare by, whatever order they were stored in. */
export function rulesKey(rules: readonly ColourRule[]): string {
  return JSON.stringify(
    rules
      .map((rule) =>
        JSON.stringify([
          rule.roleId,
          rule.mode,
          rule.mode === 'filament' ? null : rule.materials,
          rule.values,
          rule.effects === null || rule.mode === 'filament' ? null : [...rule.effects].sort(),
        ]),
      )
      .sort(),
  );
}

/**
 * Carries a change of an order's colour rules to its rows in queues (scheduler rethink spec 9.3): a
 * row's rules for a part follow while they are still the copy of the order's rules before the
 * change; a row a person gave other rules for that part keeps them.
 */
async function followOrderRules(
  trx: Transaction<Database>,
  orderId: string,
  before: readonly OrderPart[],
  after: readonly OrderPart[],
): Promise<void> {
  const rows = await trx
    .selectFrom('queue_rows')
    .select(['id', 'queue_id'])
    .where('order_id', '=', orderId)
    .execute();
  if (rows.length === 0) return;
  // The queues' row locks, in one order, as every change to a queue's rows takes them.
  await trx
    .selectFrom('queues')
    .select('id')
    .where('id', 'in', [...new Set(rows.map((row) => row.queue_id))])
    .orderBy('id')
    .forUpdate()
    .execute();
  const rowIds = rows.map((row) => row.id);
  const [targets, lines] = await Promise.all([
    trx
      .selectFrom('queue_row_targets')
      .select(['row_id', 'part_id'])
      .where('row_id', 'in', rowIds)
      .execute(),
    trx.selectFrom('queue_row_colour_rules').selectAll().where('row_id', 'in', rowIds).execute(),
  ]);
  const rulesOf = (parts: readonly OrderPart[], partId: string) =>
    parts.find((part) => part.partId === partId)?.rules ?? [];
  for (const { row_id: rowId, part_id: partId } of targets) {
    const old = rulesOf(before, partId);
    const next = rulesOf(after, partId);
    if (rulesKey(old) === rulesKey(next)) continue;
    const own: ColourRule[] = lines
      .filter((line) => line.row_id === rowId && line.part_id === partId)
      .map(ruleOf);
    if (rulesKey(own) !== rulesKey(old)) continue;
    await trx
      .deleteFrom('queue_row_colour_rules')
      .where('row_id', '=', rowId)
      .where('part_id', '=', partId)
      .execute();
    if (next.length === 0) continue;
    await trx
      .insertInto('queue_row_colour_rules')
      .values(next.map((rule) => ({ row_id: rowId, part_id: partId, ...ruleColumns(rule) })))
      .execute();
  }
}

const DATES_PROBLEMS: Record<DatesProblem, string> = {
  dates_over_total: 'The earlier dates leave nothing of the quantity for the last one',
  dates_repeat: 'Two dates of the order are the same',
  dates_after_deadline: 'An earlier date is not before the deadline',
};

/** Refuses dates that do not hold together (order dates spec). */
function checkDates(order: Parameters<typeof datesProblem>[0]): void {
  const problem = datesProblem(order);
  if (problem !== null) throw new OrderRuleError(problem, DATES_PROBLEMS[problem]);
}

/** Replaces an order's dates before the last one. */
async function writeOrderDates(
  trx: Transaction<Database>,
  orderId: string,
  earlier: readonly EarlierDate[],
): Promise<void> {
  await trx.deleteFrom('order_dates').where('order_id', '=', orderId).execute();
  if (earlier.length === 0) return;
  await trx
    .insertInto('order_dates')
    .values(earlier.map(({ deadline, quantity }) => ({ order_id: orderId, deadline, quantity })))
    .execute();
}

/** Replaces an order's part margins and colour rules. */
async function writeOrderParts(
  trx: Transaction<Database>,
  orderId: string,
  parts: OrderPart[],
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
          ...ruleColumns(rule),
        })),
      )
      .execute();
  }
}

/**
 * Checks the parts and rules of an order: every part is the target's, not archived when the order
 * is new, and every rule names a colour of its part and the farm's effects and named colours, with
 * materials and effects that are null or not empty. `stored` are the parts before the change, whose
 * effects and named colours may be deleted ones; null for a new order.
 */
async function checkParts(
  trx: Transaction<Database>,
  targetParts: string[],
  parts: OrderPart[],
  stored: readonly OrderPart[] | null,
): Promise<void> {
  if (stored === null && targetParts.length > 0) {
    const archived = await trx
      .selectFrom('parts')
      .select('name')
      .where('id', 'in', targetParts)
      .where('archived_at', 'is not', null)
      .executeTakeFirst();
    if (archived !== undefined)
      throw new OrderRuleError('archived', `${archived.name} is archived`);
  }
  for (const part of parts) {
    if (!targetParts.includes(part.partId)) {
      throw new OrderRuleError('invalid_rule', 'A rule names a part the order does not make');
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
        throw new OrderRuleError('invalid_rule', 'A rule names a colour the part does not have');
      }
      if (rule.mode !== 'filament' && rule.materials !== null && rule.materials.length === 0) {
        throw new OrderRuleError(
          'invalid_rule',
          'A rule needs one or more materials, or any material',
        );
      }
      if (rule.effects?.length === 0) {
        throw new OrderRuleError('invalid_rule', 'A rule needs one or more effects, or any effect');
      }
    }
  }
  const missing = await missingName(
    trx,
    parts.flatMap((part) => part.rules),
    (stored ?? []).flatMap((part) => part.rules),
  );
  if (missing !== null) throw new OrderRuleError(missing, MISSING_NAMES[missing]);
}
